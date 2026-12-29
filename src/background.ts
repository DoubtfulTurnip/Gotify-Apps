import {ApiFailure,DeliveryManager} from "./app/classes/delivery-manager";
import {ConnectionConfig,DeliveryRecordMap,DeliveryStatusMap,permissionPattern} from "./app/classes/delivery-state";

import {PINS_KEY,PinRef,restorePins,setPin,validPin} from "./app/classes/pins";

const CONNECTION_KEY="connections";
const RECORD_KEY="deliveryRecordsV1";
const STATUS_KEY="deliveryStatus";
const ALARM="gotify-reconcile";
let configurations:ConnectionConfig[]=[];
let pins:PinRef[]=[];
let started=false;
let storageQueue=Promise.resolve(true);
let configQueue=Promise.resolve();

function readStorage(keys:string[]):Promise<Record<string,any>> {
  return new Promise(resolve=>chrome.storage.local.get(keys,result=>resolve(result||{})));
}
function writeStorage(value:Record<string,unknown>):Promise<boolean> {
  return new Promise(resolve=>chrome.storage.local.set(value,()=>resolve(!chrome.runtime.lastError)));
}
function badge(status:DeliveryStatusMap, failed=false):void {
  const values=Object.values(status);
  const count=values.reduce((sum,r)=>sum+r.unread.length,0);
  const attention=failed||values.some(r=>["auth","permission","offline","backlog"].includes(r.state));
  chrome.browserAction.setBadgeText({text:count>999?"999+":count?String(count):attention?"!":""});
  chrome.browserAction.setBadgeBackgroundColor({color:attention?"#b45309":"#4f46a5"});
  chrome.browserAction.setTitle({title:failed?"Gotify: unable to save notification state":attention?"Gotify: check connection":count?"Gotify: "+count+" unread":"Gotify Notifications"});
}
const manager=new DeliveryManager({
  permitted:async url=>{
    const pattern=permissionPattern(url);
    return !!pattern && await new Promise<boolean>(resolve=>chrome.permissions.contains({origins:[pattern]},resolve));
  },
  getPage:async (config,before,signal)=>{
    const query=new URLSearchParams({limit:"100"});
    if(before)query.set("since",String(before));
    const combined=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
    const response=await fetch(config.url.replace(/\/+$/,"")+"/message?"+query,{
      headers:{"X-Gotify-Key":config.token,Accept:"application/json"},redirect:"error",credentials:"omit",cache:"no-store",signal:combined,
    });
    if(!response.ok)throw new ApiFailure(response.status);
    return response.json();
  },
  createSocket:config=>{
    const url=new URL(config.url.replace(/\/+$/,"")+"/stream");
    url.protocol=url.protocol==="https:"?"wss:":"ws:";
    url.searchParams.set("token",config.token);
    return new WebSocket(url);
  },
  publish:(records,status)=>{
    // Ordered persistence prevents slower older writes overwriting a new count.
    storageQueue=storageQueue.then(async()=>{
      const ok=await writeStorage({[RECORD_KEY]:records,[STATUS_KEY]:status});
      badge(status,!ok);
      if(!ok) {
        // Status still exposes unsaved/catch-up state through the badge.
        // Retry the fresh snapshot on the next alarm; no secrets in logs.
      }
      return ok;
    }).catch(()=>{badge(status,true);return false;});
  },
  deliver:message=>{
    chrome.runtime.sendMessage({kind:"gotify-delivery",message},()=>{void chrome.runtime.lastError;});
  },
  schedule:(fn,delay)=>setTimeout(fn,delay),
  cancel:timer=>clearTimeout(timer),
});
function isConfig(value:any):value is ConnectionConfig {
  return !!value&&typeof value.url==="string"&&!!permissionPattern(value.url)&&typeof value.token==="string"&&!!value.token;
}
function setConfigs(value:unknown,restored?:DeliveryRecordMap):void {
  configurations=Array.isArray(value)?value.filter(isConfig):[];
  manager.replaceConnections(configurations,restored);
}
const initialised=readStorage([CONNECTION_KEY,RECORD_KEY,PINS_KEY]).then(result=>{
  setConfigs(result[CONNECTION_KEY],result[RECORD_KEY]);
  pins=restorePins(result[PINS_KEY],new Set(configurations.map(c=>c.url)));
  started=true;
  chrome.alarms.create(ALARM,{periodInMinutes:1});
});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===ALARM)void initialised.then(()=>manager.refresh());});
window.addEventListener("online",()=>void initialised.then(()=>manager.refresh()));
chrome.permissions.onAdded.addListener(()=>void initialised.then(()=>manager.refresh(true)));
chrome.permissions.onRemoved.addListener(()=>void initialised.then(()=>manager.refresh(true)));
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="local"&&changes[CONNECTION_KEY]&&started) {
    setConfigs(changes[CONNECTION_KEY].newValue);
  }
});
chrome.runtime.onMessage.addListener((request,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||!request||typeof request.kind!=="string"){return;}
  switch(request.kind){
    case "gotify-configure":
    case "gotify-remove":{
      // The background, not popup instances, serialises config writes.
      const operation=configQueue.then(async()=>{
        await initialised;
        let next=[...configurations];
        if(request.kind==="gotify-configure"&&isConfig(request.connection)){
          next=next.filter(c=>c.url!==request.connection.url);
          next.push({url:request.connection.url,token:request.connection.token,deliveryMode:request.connection.deliveryMode==="poll"?"poll":"live"});
        }else if(request.kind==="gotify-remove"&&typeof request.url==="string"){
          next=next.filter(c=>c.url!==request.url);
        }else{return false;}
        // Do not carry pins into an account with a different credential.
        const retained=pins.filter(pin=>next.some(c=>c.url===pin.url && configurations.some(old=>old.url===c.url && old.token===c.token)));
        const ok=await writeStorage({[CONNECTION_KEY]:next,[PINS_KEY]:retained});
        if(ok){pins=retained;setConfigs(next);}
        return ok;
      });
      configQueue=operation.then(()=>undefined,()=>undefined);
      operation.then(ok=>reply({ok}),()=>reply({ok:false}));
      return true;
    }
    case "gotify-pin-set":
    case "gotify-pins-clear-server":{
      const operation=configQueue.then(async()=>{
        await initialised;
        if(typeof request.url!=="string"||!configurations.some(c=>c.url===request.url)) return false;
        let next:PinRef[]|null;
        if(request.kind==="gotify-pin-set"){
          if(!validPin({url:request.url,id:request.id})||typeof request.pinned!=="boolean") return false;
          next=setPin(pins,{url:request.url,id:request.id},request.pinned);
        } else next=pins.filter(p=>p.url!==request.url);
        if(!next) return false;
        const ok=await writeStorage({[PINS_KEY]:next});
        if(ok) pins=next;
        return ok;
      });
      configQueue=operation.then(()=>undefined,()=>undefined);
      operation.then(ok=>reply({ok}),()=>reply({ok:false}));
      return true;
    }
    case "gotify-read":
    case "gotify-read-many":
      void initialised.then(async()=>{
        const accepted=request.kind==="gotify-read-many" ? manager.markReadMany(request.groups) : manager.markRead(request.url,request.id);
        return accepted && await storageQueue;
      }).then(ok=>reply({ok}),()=>reply({ok:false}));
      return true;
    case "gotify-refresh":
      void initialised.then(()=>manager.refresh(true));break;
  }
});
