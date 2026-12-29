import {MAX_PINS,pinKey,restorePins,setPin} from "./pins";

describe("persistent pins",()=>{
 const a={url:"https://a.example",id:1};const b={url:"https://b.example",id:1};
 it("never conflates identical message IDs on different servers",()=>{
   expect(pinKey(a)).not.toBe(pinKey(b));
   const pins=setPin(setPin([],a,true),b,true);
   expect(pins).toEqual([a,b]);expect(setPin(pins,a,true)).toBe(pins);
   expect(setPin(pins,a,false)).toEqual([b]);
 });
 it("restores only valid configured server IDs and strips private message payloads",()=>{
   expect(restorePins([{...a,title:"private",token:"fake"},a,b,{url:"javascript:alert(1)",id:1},{...a,id:-1}],new Set([a.url]))).toEqual([a]);
 });
 it("bounds pins without silently evicting favourites",()=>{
   const pins=Array.from({length:MAX_PINS},(_,i)=>({...a,id:i+1}));
   expect(setPin(pins,{...a,id:MAX_PINS+1},true)).toBeNull();
   expect(setPin(pins,a,false).length).toBe(MAX_PINS-1);
 });
});
