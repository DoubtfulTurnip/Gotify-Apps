import {ApiFailure,DeliveryDependencies,DeliveryManager} from "./delivery-manager";
import {DeliveryRecordMap,DeliveryStatusMap} from "./delivery-state";

describe("background delivery manager",()=>{
  const url="https://gotify.example";
  const config={url,token:"fixture"};
  const flush=async()=>{for(let i=0;i<20;i++) await Promise.resolve();};
  function setup(){
    let page={messages:[{id:3}],paging:{since:0}};
    let permitted=true;
    let reject:number|undefined;
    const sockets:any[]=[];
    let records:DeliveryRecordMap={};let status:DeliveryStatusMap={};
    const delivered:number[]=[];const timers=new Map<number,()=>void>();let timer=0;
    const deps:DeliveryDependencies={
      permitted:async()=>permitted,
      getPage:async()=>{if(reject)throw new ApiFailure(reject);return page;},
      createSocket:()=>{const s:any={readyState:0,close:()=>{s.readyState=3;}};sockets.push(s);return s;},
      publish:(r,s)=>{records=r;status=s;},
      deliver:m=>delivered.push(m.id),
      schedule:fn=>{timers.set(++timer,fn);return timer as any;},
      cancel:id=>{timers.delete(id as any);},
    };
    const manager=new DeliveryManager(deps);
    return {manager,sockets,timers,delivered,get records(){return records},get status(){return status},set page(p){page=p},set permitted(p){permitted=p},set reject(p){reject=p}};
  }
  it("reconnects after clean close while popup is closed and recovers missed messages",async()=>{
    const t=setup();t.manager.replaceConnections([config]);await flush();
    expect(t.sockets.length).toBe(1);
    const first=t.sockets[0];first.readyState=1;first.onopen();await flush();
    first.onmessage({data:JSON.stringify({id:4})});
    expect(t.status[url].unread).toEqual([4]);
    first.onclose();expect(t.timers.size).toBe(1);
    t.page={messages:[{id:6},{id:5},{id:4},{id:3}],paging:{since:0}};
    const retry=[...t.timers.entries()][0];t.timers.delete(retry[0]);retry[1]();await flush();
    expect(t.sockets.length).toBe(2);expect(t.status[url].unread).toEqual([4,6,5]);
    expect(t.delivered).toEqual([4,6,5]);
    t.manager.markRead(url,6);expect(t.status[url].unread).toEqual([4,5]);
  });
  it("bulk marks an entire 64-message snapshot, preserving new arrivals and other servers",async()=>{
    const t=setup(); const other="https://other.example";
    const ids=Array.from({length:64},(_,i)=>i+1);
    t.manager.replaceConnections([config,{...config,url:other}],{
      [url]:{cursor:64,seen:[],unread:ids,state:"offline",unreadApps:Object.fromEntries(ids.map(id=>[id,1]))},
      [other]:{cursor:64,seen:[],unread:[1],state:"offline",unreadApps:{1:2}}
    });
    await flush();
    t.sockets[0].onmessage({data:JSON.stringify({id:65,appid:3})});
    expect(t.manager.markReadMany([{url,ids}])).toBeTrue();
    expect(t.status[url].unread).toEqual([65]);
    expect(t.status[url].unreadApps).toEqual({65:3});
    expect(t.status[other].unread).toEqual([1]);
    expect(t.manager.markReadMany([{url,ids:[65]},{url:"https://missing.example",ids:[1]}])).toBeFalse();
    expect(t.status[url].unread).toEqual([65]);
  });
  it("honours polling selection, persists unread across restart, and never starts a stream",async()=>{
    const t=setup();t.manager.replaceConnections([{...config,deliveryMode:"poll"}],{[url]:{cursor:2,seen:[],unread:[2],state:"offline"}});
    await flush();expect(t.sockets.length).toBe(0);expect(t.status[url].state).toBe("polling");
    expect(t.status[url].unread).toEqual([2,3]);
  });
  it("stops retries on auth refusal and exposes revoked permission",async()=>{
    const t=setup();t.reject=401;t.manager.replaceConnections([config]);await flush();
    expect(t.status[url].state).toBe("auth");expect(t.timers.size).toBe(0);
    t.reject=undefined;t.permitted=false;t.manager.refresh(true);await flush();
    expect(t.status[url].state).toBe("permission");expect(t.sockets.length).toBe(0);
  });
  it("removal cancels socket and reconnect timers",async()=>{
    const t=setup();t.manager.replaceConnections([config]);await flush();
    t.sockets[0].onerror();expect(t.timers.size).toBe(1);
    t.manager.replaceConnections([]);expect(t.timers.size).toBe(0);expect(t.status[url]).toBeUndefined();
  });
});
