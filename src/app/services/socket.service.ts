import {Injectable} from "@angular/core";
import {BehaviorSubject,from,merge,Observable,Subject} from "rxjs";
import {GotifySocket} from "../classes/gotify-socket";
import {ConnectionConfig,DeliveryMode,DeliveryStatusMap,permissionPattern} from "../classes/delivery-state";
import {Message} from "../models/message.model";
import {PINS_KEY,PinRef,restorePins} from "../classes/pins";

@Injectable({providedIn:"root"})
export class SocketService {
  private socketsMap=new Map<string,GotifySocket>();
  private connections=new BehaviorSubject<GotifySocket[]>([]);
  private opened=new Subject<GotifySocket>();
  private statusSubject=new BehaviorSubject<DeliveryStatusMap>({});
  private messages=new Subject<Message>();
  private pinSubject=new BehaviorSubject<PinRef[]>([]);
  public pins$=this.pinSubject.asObservable();
  public sockets=this.connections.asObservable();
  public status$=this.statusSubject.asObservable();
  public messages$=this.messages.asObservable();
  public $=new Observable<GotifySocket>(observer=>{
    for(const value of this.socketsMap.values())observer.next(value);
    return this.opened.subscribe(observer);
  });
  private loaded?:Promise<boolean>;

  constructor(){
    chrome.storage.onChanged.addListener((changes,area)=>{
      if(area!=="local")return;
      if(changes.connections)this.applyConnections(changes.connections.newValue);
      if(changes.deliveryStatus)this.statusSubject.next((changes.deliveryStatus.newValue||{}) as DeliveryStatusMap);
      if(changes[PINS_KEY])this.pinSubject.next(restorePins(changes[PINS_KEY].newValue,new Set(this.socketsMap.keys())));
    });
    chrome.runtime.onMessage?.addListener((request,sender)=>{
      if(sender.id!==chrome.runtime.id||request?.kind!=="gotify-delivery"||!request.message)return;
      const raw=request.message;
      if(this.socketsMap.has(raw.url))this.messages.next(new Message().deserialize(raw).setURL(raw.url));
    });
  }
  private applyConnections(value:unknown):void{
    const configs=Array.isArray(value)?value as ConnectionConfig[]:[];
    const next=new Map<string,GotifySocket>();
    const newSockets:GotifySocket[]=[];
    for(const c of configs){
      if(!c||typeof c.url!=="string"||typeof c.token!=="string"||!permissionPattern(c.url))continue;
      const old=this.socketsMap.get(c.url);
      if(old&&old.GetToken()===c.token&&old.deliveryMode===(c.deliveryMode||"live")){next.set(c.url,old);continue;}
      const socket=new GotifySocket(c.url,c.deliveryMode||"live").SetToken(c.token);next.set(c.url,socket);newSockets.push(socket);
    }
    this.socketsMap=next;
    this.connections.next([...next.values()]);
    newSockets.forEach(s=>this.opened.next(s));
  }
  public initSocket(){return from(this.socketsMap.values());}
  private send(request:unknown):Promise<boolean>{
    return new Promise(resolve=>{
      if(!chrome.runtime.sendMessage){resolve(false);return;}
      chrome.runtime.sendMessage(request,result=>resolve(!chrome.runtime.lastError&&result?.ok===true));
    });
  }
  public async open(url:string,token:string,deliveryMode:DeliveryMode="live"):Promise<boolean>{
    const ok=await this.send({kind:"gotify-configure",connection:{url,token,deliveryMode}});
    if (!ok || !await this.reload()) return false;
    const saved = this.socketsMap.get(url);
    return !!saved && saved.GetToken() === token && saved.deliveryMode === deliveryMode;
  }
  public async close(url:string):Promise<boolean>{
    const ok=await this.send({kind:"gotify-remove",url});
    return ok && await this.reload() && !this.socketsMap.has(url);
  }
  private reload():Promise<boolean>{
    return new Promise(resolve=>chrome.storage.local.get(["connections","deliveryStatus",PINS_KEY],res=>{
      // A failed storage query must not wipe the list visible in the UI.
      if (chrome.runtime.lastError || !res) { resolve(false); return; }
      this.applyConnections(res.connections);
      this.statusSubject.next((res.deliveryStatus||{}) as DeliveryStatusMap);
      this.pinSubject.next(restorePins(res[PINS_KEY],new Set(this.socketsMap.keys())));
      resolve(true);
    }));
  }
  public loadConnections(){
    if(!this.loaded)this.loaded=this.reload();
    return this.loaded;
  }
  public getSocket(url:string){return this.socketsMap.get(url);}
  public getNumConnections(){return this.socketsMap.size;}
  public markRead(url:string,id?:number):Promise<boolean>{return this.send({kind:"gotify-read",url,id});}
  public markReadMany(groups:{url:string;ids:number[]}[]):Promise<boolean>{return this.send({kind:"gotify-read-many",groups});}
  public setPin(url:string,id:number,pinned:boolean):Promise<boolean>{return this.send({kind:"gotify-pin-set",url,id,pinned});}
  public clearPins(url:string):Promise<boolean>{return this.send({kind:"gotify-pins-clear-server",url});}
  public refresh():void{void this.send({kind:"gotify-refresh"});}
  public requestPermission(url:string):Promise<boolean>{
    const pattern=permissionPattern(url);
    if(!pattern||!this.socketsMap.has(url)||!chrome.permissions)return Promise.resolve(false);
    return new Promise(resolve=>chrome.permissions.request({origins:[pattern]},granted=>{
      if(granted)this.refresh();resolve(granted&&!chrome.runtime.lastError);
    }));
  }
}
