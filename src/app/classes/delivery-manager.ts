import {Message} from "../models/message.model";
import {ConnectionConfig,DeliveryRecord,DeliveryRecordMap,DeliveryStatusMap,freshRecord,markRecordRead,markRecordsRead,backfillUnreadApps,observeId,permissionPattern,publicStatus,reconcileRecord,restoreRecord} from "./delivery-state";

export interface DeliveryDependencies {
  permitted(url: string): Promise<boolean>;
  getPage(config: ConnectionConfig, before: number, signal: AbortSignal): Promise<{messages: unknown[]; paging:{since:number}}>;
  createSocket(config: ConnectionConfig): WebSocket;
  publish(records: DeliveryRecordMap, status: DeliveryStatusMap): void;
  deliver(message: Message): void;
  schedule(fn: () => void, delay: number): ReturnType<typeof setTimeout>;
  cancel(timer: ReturnType<typeof setTimeout>): void;
}
export class ApiFailure extends Error {
  constructor(public readonly status: number) { super("Gotify request failed"); }
}
interface Session {
  config: ConnectionConfig;
  record: DeliveryRecord;
  socket?: WebSocket;
  timer?: ReturnType<typeof setTimeout>;
  handshake?: ReturnType<typeof setTimeout>;
  attempt: number;
  busy: boolean;
  abort?: AbortController;
}

/** Owns exactly one background connection per saved server. All user-facing
 * status comes from the actual stream / authenticated REST result. */
export class DeliveryManager {
  private sessions = new Map<string, Session>();

  constructor(private readonly deps: DeliveryDependencies) {}

  public replaceConnections(configs: ConnectionConfig[], restored?: DeliveryRecordMap): void {
    const next = new Map<string,ConnectionConfig>();
    const retained = new Map<string,DeliveryRecord>();
    for (const c of configs) {
      if (c && typeof c.url === "string" && typeof c.token === "string" && c.token && permissionPattern(c.url)) {
        next.set(c.url, {url:c.url,token:c.token, deliveryMode:c.deliveryMode === "poll" ? "poll" : "live"});
      }
    }
    for (const [url, s] of this.sessions) {
      const c = next.get(url);
      if (!c || c.token !== s.config.token || c.deliveryMode !== s.config.deliveryMode) {
        if(c && c.token===s.config.token)retained.set(url,s.record);
        this.sessions.delete(url);
        this.stop(s);
      }
    }
    for (const [url,c] of next) {
      if (this.sessions.has(url)) { continue; }
      const record = retained.has(url) ? restoreRecord(retained.get(url)) : restored && Object.hasOwn(restored,url) ? restoreRecord(restored[url]) : freshRecord();
      const session: Session = {config:c,record,attempt:0,busy:false};
      this.sessions.set(url,session);
      void this.tick(session);
    }
    this.publish();
  }

  public refresh(force=false): void {
    for (const s of this.sessions.values()) { if(force||s.record.state!=="auth")void this.tick(s); }
  }

  public markRead(url: string, id?: number): boolean {
    const s = this.sessions.get(url);
    if (s && (id === undefined || Number.isSafeInteger(id))) {
      markRecordRead(s.record,id); this.publish(); return true;
    }
    return false;
  }

  public markReadMany(groups: {url:string; ids:number[]}[]): boolean {
    if (!Array.isArray(groups) || !groups.length || groups.some(g=>!g || typeof g.url!=="string" ||
      !this.sessions.has(g.url) || !Array.isArray(g.ids) || g.ids.some(id=>!Number.isSafeInteger(id)||id<=0))) return false;
    for (const g of groups) markRecordsRead(this.sessions.get(g.url).record,g.ids);
    this.publish();
    return true;
  }

  private alive(s:Session): boolean { return this.sessions.get(s.config.url) === s; }
  private clearTimer(s:Session): void {
    if (s.timer !== undefined) { this.deps.cancel(s.timer); s.timer=undefined; }
  }
  private closeSocket(s:Session): void {
    if (s.handshake !== undefined) {this.deps.cancel(s.handshake);s.handshake=undefined;}
    const ws=s.socket; s.socket=undefined;
    if (ws) {
      ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;
      try {ws.close();} catch { /* already closed */ }
    }
  }
  private stop(s:Session): void {
    this.clearTimer(s); this.closeSocket(s); s.abort?.abort();
  }
  private publish():void {
    const records = new Map([...this.sessions].map(([url,s])=>[url,s.record]));
    const snapshot=Object.fromEntries([...records].map(([url,r])=>[url,{
      ...r, unread:[...r.unread], seen:[...r.seen], unreadApps:{...r.unreadApps},
    }]));
    this.deps.publish(snapshot,publicStatus(records));
  }

  private retry(s:Session):void {
    if (!this.alive(s) || s.config.deliveryMode==="poll" || s.timer!==undefined ||
        s.record.state==="auth" || s.record.state==="permission") { return; }
    const delay=Math.min(60_000,1000*2**Math.min(s.attempt++,6));
    s.timer=this.deps.schedule(()=>{s.timer=undefined;void this.tick(s);},delay);
  }

  private ensureSocket(s:Session):void {
    if (!this.alive(s) || s.config.deliveryMode==="poll" || s.socket || s.timer!==undefined) {return;}
    let ws:WebSocket;
    try {ws=this.deps.createSocket(s.config);} catch {this.retry(s);return;}
    s.socket=ws;
    const current=()=>this.alive(s)&&s.socket===ws;
    const failed=()=>{
      if (!current()) { return; }
      this.closeSocket(s);
      if (s.record.state!=="auth" && s.record.state!=="permission") {
        s.record.state=s.record.lastSync && Date.now()-s.record.lastSync<120_000 ? "polling" : "offline";
        this.publish(); this.retry(s);
      }
    };
    ws.onopen=()=>{
      if (!current()) {return;}
      if (s.handshake!==undefined) {this.deps.cancel(s.handshake);s.handshake=undefined;}
      s.attempt=0; s.record.state="live";this.publish();void this.tick(s);
    };
    ws.onmessage=(event)=>{
      if (!current()) {return;}
      try {
        const data=JSON.parse(event.data);
        if (!data || !Number.isSafeInteger(data.id) || data.id<=0) {return;}
        if (observeId(s.record,data.id,data.appid)) {
          this.publish(); this.deps.deliver(new Message().deserialize(data).setURL(s.config.url));
        }
      } catch { /* never expose malformed payloads or connection secrets */ }
    };
    ws.onclose=failed;
    ws.onerror=failed;
    s.handshake=this.deps.schedule(failed,15_000);
  }

  private async tick(s:Session):Promise<void> {
    if (!this.alive(s)||s.busy) {return;}
    s.busy=true;
    try {
      if (!await this.deps.permitted(s.config.url)) {
        if (!this.alive(s)) {return;}
        this.stop(s);s.record.state="permission";this.publish();return;
      }
      if (!this.alive(s)) {return;}
      s.abort=new AbortController();
      const result=await reconcileRecord(s.record,s.config.url,
        before=>this.deps.getPage(s.config,before,s.abort.signal),5,()=>this.alive(s),m=>this.deps.deliver(m));
      if (!this.alive(s)) {return;}
      if (result.complete) {
        try { await backfillUnreadApps(s.record,before=>this.deps.getPage(s.config,before,s.abort.signal),()=>this.alive(s)); }
        catch { /* Legacy metadata is optional; do not turn a healthy connection offline. */ }
        if (!this.alive(s)) return;
      }

      if (!result.complete) {s.record.state="backlog";}
      else {s.record.state=s.socket?.readyState===1?"live":"polling";}
      // If REST finds notifications the supposedly-live socket missed,
      // reconnect once, but only when not already reconnecting.
      if (s.config.deliveryMode!=="poll" && result.newMessages.length>0 &&
          s.socket?.readyState===1) {
        this.closeSocket(s); s.record.state="polling";this.retry(s);
      }
      this.ensureSocket(s);
      this.publish();
    } catch (e) {
      if (!this.alive(s)) {return;}
      if (e instanceof ApiFailure && (e.status===401||e.status===403)) {
        this.stop(s);s.record.state="auth";
      } else {s.record.state="offline";this.closeSocket(s);this.retry(s);}
      this.publish();
    } finally {s.busy=false; s.abort=undefined;}
  }
}
