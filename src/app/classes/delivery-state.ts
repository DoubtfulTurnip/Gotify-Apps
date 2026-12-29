import {Message} from "../models/message.model";

export type DeliveryMode = "live" | "poll";
export type DeliveryState = "connecting" | "live" | "polling" | "offline" | "auth" | "backlog" | "permission";
export interface ConnectionConfig { url: string; token: string; deliveryMode?: DeliveryMode; }
export interface DeliveryStatus { state: DeliveryState; unread: number[]; unreadApps?: Record<number, number>; lastSync?: number; }
export interface DeliveryRecord extends DeliveryStatus {
  cursor: number | null;
  seen: number[];
  scanBefore?: number;
  scanHigh?: number;
  unreadLookupBefore?: number;
}
export type DeliveryStatusMap = Record<string, DeliveryStatus>;
export type DeliveryRecordMap = Record<string, DeliveryRecord>;

export function freshRecord(): DeliveryRecord {
  return {state: "connecting", unread: [], cursor: null, seen: []};
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Persist only unread message/application identifiers and delivery cursors, never content. */
export function restoreRecord(value: unknown): DeliveryRecord {
  if (!value || typeof value !== "object") { return freshRecord(); }
  const r = value as DeliveryRecord;
  const ids = (x: unknown) => Array.isArray(x) ? [...new Set(x.filter(validId))] : [];
  const out = freshRecord();
  out.cursor = validId(r.cursor) || r.cursor === 0 ? r.cursor : null;
  out.unread = ids(r.unread);
  out.seen = ids(r.seen);
  out.unreadApps = {};
  for (const id of out.unread) {
    const app = r.unreadApps?.[id];
    if (validId(app)) out.unreadApps[id] = app;
  }
  if (validId(r.unreadLookupBefore) || r.unreadLookupBefore === 0) out.unreadLookupBefore = r.unreadLookupBefore;
  if (validId(r.scanBefore) && validId(r.scanHigh)) {
    out.scanBefore = r.scanBefore; out.scanHigh = r.scanHigh;
  }
  if (typeof r.lastSync === "number" && Number.isFinite(r.lastSync)) { out.lastSync = r.lastSync; }
  return out;
}

export function rememberUnreadApp(record: DeliveryRecord, id: number, appid: number): void {
  if (validId(appid) && record.unread.includes(id)) (record.unreadApps ??= {})[id] = appid;
}
export function observeId(record: DeliveryRecord, id: number, appid = 0): boolean {
  rememberUnreadApp(record, id, appid);
  if (!validId(id) || (record.cursor !== null && id <= record.cursor) || record.seen.includes(id)) {
    return false;
  }
  record.seen.push(id);
  if (!record.unread.includes(id)) { record.unread.push(id); }
  rememberUnreadApp(record, id, appid);
  return true;
}

export function markRecordRead(record: DeliveryRecord, id?: number): void {
  record.unread = id === undefined ? [] : record.unread.filter(candidate => candidate !== id);
  if (id === undefined) record.unreadApps = {};
  else if (record.unreadApps) delete record.unreadApps[id];
  if (validId(id) && (record.cursor === null || id > record.cursor) && !record.seen.includes(id)) {
    record.seen.push(id);
  }
}

/** Apply one explicit snapshot atomically; arrivals after the click stay unread. */
export function markRecordsRead(record: DeliveryRecord, ids: number[]): void {
  const selected = new Set(ids.filter(validId));
  for (const id of record.unread) {
    if (selected.has(id) && (record.cursor === null || id > record.cursor) && !record.seen.includes(id)) record.seen.push(id);
  }
  record.unread = record.unread.filter(id => !selected.has(id));
  for (const id of selected) if (record.unreadApps) delete record.unreadApps[id];
}

export interface Page { messages: unknown[]; paging: { since: number }; }
export interface ReconcileResult { complete: boolean; newMessages: Message[]; }

/** Read up to a fixed number of server pages per pass. Never advance the
 * committed high-water mark until the older boundary has been reached.
 * A partial pass persists the pagination cursor and resumes on the next
 * alarm, so arbitrary gaps are not dropped. */
export async function reconcileRecord(
  record: DeliveryRecord, url: string, getPage: (before: number) => Promise<Page>,
  maxPages = 5, active: () => boolean = () => true, discovered: (message: Message) => void = () => {},
): Promise<ReconcileResult> {
  const newMessages: Message[] = [];
  let before = record.scanBefore || 0;
  let high = record.scanHigh || 0;
  // Keep the newest notifications timely even during lengthy older backfill.
  // Do not move scanHigh or the old checkpoint: that would lose the gap
  // between the original snapshot and the newest page.
  if (before) {
    const latest = await getPage(0);
    if (!active()) { return {complete: false, newMessages: []}; }
    if (!Array.isArray(latest.messages)) { throw new Error("Invalid message response"); }
    for (const raw of latest.messages) {
      if (!raw || typeof raw !== "object" || !validId((raw as Message).id)) {
        throw new Error("Invalid message identifier");
      }
      const msg = new Message().deserialize(raw).setURL(url);
      if (observeId(record,msg.id,msg.appid)) { newMessages.push(msg); discovered(msg); }
    }
  }
  for (let i = 0; i < maxPages; i++) {
    const page = await getPage(before);
    if (!active()) { return {complete: false, newMessages: []}; }
    if (!Array.isArray(page.messages) || !page.paging || typeof page.paging.since !== "number") {
      throw new Error("Invalid message response");
    }
    const msgs = page.messages.map(raw => {
      if (!raw || typeof raw !== "object" || !validId((raw as Message).id)) {
        throw new Error("Invalid message identifier");
      }
      return new Message().deserialize(raw).setURL(url);
    }).sort((a, b) => b.id - a.id);
    if (before && msgs.some(msg => msg.id >= before)) { throw new Error("Invalid pagination boundary"); }
    for (const msg of msgs) rememberUnreadApp(record,msg.id,msg.appid);
    if (record.cursor === null) {
      // First use/upgrade: do not count all historic server messages as newly
      // unread. Live messages seen during initialisation remain unread.
      record.cursor = msgs[0]?.id || 0;
      record.seen = record.seen.filter(id => id > record.cursor);
      record.lastSync = Date.now();
      return {complete: true, newMessages};
    }
    if (!before) { high = msgs[0]?.id || record.cursor; }
    const reached = msgs.some(m => m.id <= record.cursor);
    for (const msg of msgs) {
      if (observeId(record, msg.id,msg.appid)) { newMessages.push(msg); discovered(msg); }
    }
    const next = page.paging.since;
    if (reached || next === 0 || msgs.length === 0) {
      record.cursor = Math.max(record.cursor, high);
      record.seen = record.seen.filter(id => id > record.cursor);
      delete record.scanBefore; delete record.scanHigh;
      record.lastSync = Date.now();
      return {complete: true, newMessages};
    }
    if (!validId(next) || next !== msgs[msgs.length - 1].id || (before && next >= before)) {
      throw new Error("Invalid pagination cursor");
    }
    record.scanBefore = before = next;
    record.scanHigh = high;
  }
  return {complete: false, newMessages};
}

/** Upgrade old unread-ID-only records without fetching an unlimited history.
 * Keep unidentified IDs visible in All until explicitly marked read. */
export async function backfillUnreadApps(record: DeliveryRecord, getPage: (before: number) => Promise<Page>,
  active: () => boolean, maxPages = 3): Promise<void> {
  for (let i=0; i<maxPages; i++) {
    const unknown = record.unread.filter(id => !record.unreadApps?.[id]);
    if (!unknown.length || record.unreadLookupBefore === 0) return;
    const max = unknown.reduce((a,b)=>Math.max(a,b));
    const before = Math.min(record.unreadLookupBefore ?? Number.MAX_SAFE_INTEGER, max === Number.MAX_SAFE_INTEGER ? max : max+1);
    if (unknown.every(id=>id>=before)) { record.unreadLookupBefore=0; return; }
    const page = await getPage(before);
    if (!active()) return;
    if (!Array.isArray(page.messages) || !page.paging || typeof page.paging.since !== "number") throw new Error("Invalid unread lookup response");
    const msgs = page.messages.map(raw=>new Message().deserialize(raw)).sort((a,b)=>b.id-a.id);
    if (msgs.some(m=>!validId(m.id)||m.id>=before)) throw new Error("Invalid unread lookup boundary");
    for (const msg of msgs) rememberUnreadApp(record,msg.id,msg.appid);
    const next=page.paging.since;
    if (!next || !msgs.length || next <= unknown.reduce((a,b)=>Math.min(a,b))) { record.unreadLookupBefore=0; return; }
    if (!validId(next)||next!==msgs[msgs.length-1].id||next>=before) throw new Error("Invalid unread lookup cursor");
    record.unreadLookupBefore=next;
  }
}

export function permissionPattern(url: string): string | null {
  try {
    const p = new URL(url);
    if (!(p.protocol === "https:" || p.protocol === "http:") || p.username || p.password || p.search || p.hash) { return null; }
    return p.protocol + "//" + p.hostname + "/*";
  } catch { return null; }
}

export function publicStatus(records: Map<string, DeliveryRecord>): DeliveryStatusMap {
  return Object.fromEntries([...records].map(([url, r]) => [url, {
    state: r.state, unread: [...r.unread], unreadApps: {...r.unreadApps}, ...(r.lastSync !== undefined ? {lastSync: r.lastSync} : {}),
  }]));
}
