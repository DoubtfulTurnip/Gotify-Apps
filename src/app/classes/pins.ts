import {permissionPattern} from "./delivery-state";

export const PINS_KEY = "pinnedNotificationsV1";
export const MAX_PINS = 100;
export interface PinRef {url:string;id:number;}
export function pinKey(pin:PinRef):string {return JSON.stringify([pin.url,pin.id]);}
export function validPin(value:unknown):value is PinRef {
  const p=value as PinRef;
  return !!p && typeof p.url==="string" && !!permissionPattern(p.url) && Number.isSafeInteger(p.id) && p.id>0;
}
/** Keep only device-local server/message identifiers, never content or credentials. */
export function restorePins(raw:unknown, permitted?:Set<string>):PinRef[] {
  if(!Array.isArray(raw)) return [];
  const result=new Map<string,PinRef>();
  for(const pin of raw) {
    if(!validPin(pin)||permitted&&!permitted.has(pin.url)) continue;
    result.set(pinKey(pin),{url:pin.url,id:pin.id});
    if(result.size>=MAX_PINS) break;
  }
  return [...result.values()];
}
export function setPin(pins:PinRef[],ref:PinRef,pinned:boolean):PinRef[]|null {
  const existing=pins.some(p=>pinKey(p)===pinKey(ref));
  if(pinned && !existing) return pins.length>=MAX_PINS?null:[...pins,{url:ref.url,id:ref.id}];
  if(!pinned && existing) return pins.filter(p=>pinKey(p)!==pinKey(ref));
  return pins;
}
