import {freshRecord,markRecordRead,markRecordsRead,backfillUnreadApps,publicStatus,observeId,permissionPattern,reconcileRecord,restoreRecord} from "./delivery-state";

describe("delivery reconciliation", () => {
  const host = "https://gotify.example";
  const page = (ids: number[], since = 0) => ({messages: ids.map(id => ({id, title:"Fixture"})), paging:{since}});
  it("persists app counters, upgrades legacy unread and clears only the requested snapshot", async()=>{
    const r=restoreRecord({cursor:65,seen:[],unread:Array.from({length:64},(_,i)=>i+1)});
    await backfillUnreadApps(r,async before=>({messages:Array.from({length:Math.min(before-1,32)},(_,i)=>({id:before-1-i,appid:(before-1-i)%2+1})),paging:{since:before>33?before-32:0}}),()=>true,3);
    expect(Object.keys(r.unreadApps).length).toBe(64);
    const snapshot=[...r.unread];
    observeId(r,66,3);
    markRecordsRead(r,snapshot);
    const restored=restoreRecord(JSON.parse(JSON.stringify(r)));
    expect(restored.unread).toEqual([66]);
    expect(publicStatus(new Map([[host,restored]]))[host].unreadApps).toEqual({66:3});
    expect(observeId(restored,66,3)).toBeFalse();
  });
  it("retains unknown legacy IDs if history no longer contains them",async()=>{
    const r=restoreRecord({cursor:10,seen:[],unread:[2,3]});
    await backfillUnreadApps(r,async()=>({messages:[{id:3,appid:7}],paging:{since:0}}),()=>true);
    expect(r.unread).toEqual([2,3]);
    expect(r.unreadApps).toEqual({3:7});
    expect(r.unreadLookupBefore).toBe(0);
    markRecordsRead(r,[2,3]);expect(r.unread).toEqual([]);
  });
  it("establishes a baseline without marking historical messages unread", async () => {
    const r = freshRecord();
    observeId(r, 10);
    await reconcileRecord(r, host, async () => page([10,9,8]));
    expect(r.cursor).toBe(10); expect(r.unread).toEqual([10]);
  });
  it("recovers missed messages without duplicate counts or resurrecting a read live item", async () => {
    const r = restoreRecord({cursor:3,unread:[],seen:[]});
    expect(observeId(r, 6)).toBeTrue();
    markRecordRead(r, 6);
    const result = await reconcileRecord(r, host, async () => page([6,5,4,3]));
    expect(result.newMessages.map(m => m.id)).toEqual([5,4]);
    expect(r.unread).toEqual([5,4]); expect(r.cursor).toBe(6);
    expect(observeId(r,6)).toBeFalse();
  });
  it("continues a partial pagination pass after a restart", async () => {
    const r = restoreRecord({cursor:2,unread:[],seen:[]});
    const first = await reconcileRecord(r,host,async () => page([8,7,6],6),1);
    expect(first.complete).toBeFalse(); expect(r.cursor).toBe(2);
    const recovered = restoreRecord(JSON.parse(JSON.stringify(r)));
    const resumed = await reconcileRecord(recovered,host,async before => before===0 ? page([10,9,8],8) : before===6 ? page([5,4,3],3) : page([2,1]),3);
    expect(resumed.complete).toBeTrue();
    expect(recovered.cursor).toBe(8); expect(recovered.unread).toEqual([8,7,6,10,9,5,4,3]);
  });
  it("does not advance cursor if a failed request or invalid pagination occurs", async () => {
    const r = restoreRecord({cursor:2,unread:[],seen:[]});
    await expectAsync(reconcileRecord(r,host,async () => {throw Error("offline")})).toBeRejected();
    expect(r.cursor).toBe(2);
    await expectAsync(reconcileRecord(r,host,async () => page([7,6],5))).toBeRejected();
    expect(r.cursor).toBe(2);
  });
  it("stops processing when a connection has been removed during a fetch", async () => {
    const r=restoreRecord({cursor:2,unread:[],seen:[]});
    const out=await reconcileRecord(r,host,async ()=>page([3]),5,()=>false);
    expect(out.newMessages).toEqual([]);expect(r.unread).toEqual([]);
  });
  it("does not include credentials or path in runtime permission patterns", () => {
    expect(permissionPattern("https://example.test:9443/gotify")).toBe("https://example.test/*");
    expect(permissionPattern("https://u:p@example.test")).toBeNull();
    expect(permissionPattern("https://example.test/?token=secret")).toBeNull();
  });
  it("does not resurrect a message explicitly read before background polling", async () => {
    const r = restoreRecord({cursor:3,unread:[],seen:[]});
    markRecordRead(r,5);
    await reconcileRecord(r,host,async ()=>page([5,4,3]));
    expect(r.unread).toEqual([4]); expect(r.cursor).toBe(5);
  });
  it("checks the newest page during backlog without skipping the old checkpoint", async () => {
    const r=restoreRecord({cursor:2,unread:[8,7,6],seen:[8,7,6],scanBefore:6,scanHigh:8});
    const calls:number[]=[];
    const out=await reconcileRecord(r,host,async before=>{calls.push(before);return before===0?page([12,11,10],10):page([5,4,3],3);},1);
    expect(calls).toEqual([0,6]);expect(out.complete).toBeFalse();
    expect(r.cursor).toBe(2);expect(r.scanBefore).toBe(3);expect(r.scanHigh).toBe(8);
    expect(r.unread).toContain(12);
  });
});
