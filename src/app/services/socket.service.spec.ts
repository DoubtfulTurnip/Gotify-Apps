import { TestBed } from "@angular/core/testing";

import { SocketService } from "./socket.service";

describe("SocketService", () => {
  beforeEach(() => TestBed.configureTestingModule({}));

  const url = "https://gotify.example";
  const token = "fixture-token";
  it("does not report setup success without an affirmative background response", async () => {
    const service = TestBed.inject(SocketService);
    spyOn(chrome.runtime, "sendMessage").and.callFake(((_request: unknown, cb: any) => cb(undefined)) as any);
    expect(await service.open(url, token)).toBeFalse();
  });
  it("verifies the saved connection after the background acknowledges it", async () => {
    const service = TestBed.inject(SocketService);
    spyOn(chrome.runtime, "sendMessage").and.callFake(((_request: unknown, cb: any) => cb({ok:true})) as any);
    const get = spyOn(chrome.storage.local, "get").and.callFake(((_keys: unknown, cb: any) => cb({connections:[]})) as any);
    expect(await service.open(url, token)).toBeFalse();
    get.and.callFake(((_keys: unknown, cb: any) => cb({connections:[{url,token,deliveryMode:"live"}]})) as any);
    expect(await service.open(url, token)).toBeTrue();
    expect(await service.close(url)).toBeFalse();
    get.and.callFake(((_keys: unknown, cb: any) => cb({connections:[]})) as any);
    expect(await service.close(url)).toBeTrue();
  });
  it("reports failed bulk persistence instead of pretending to clear unread",async()=>{
    const service=TestBed.inject(SocketService);
    const send=spyOn(chrome.runtime,"sendMessage").and.callFake(((_request:unknown, cb:any)=>cb({ok:false})) as any);
    const groups=[{url,ids:[1,2]}];
    expect(await service.markReadMany(groups)).toBeFalse();
    expect(send.calls.mostRecent().args[0] as any).toEqual({kind:"gotify-read-many",groups});
  });
  it("sends an explicit idempotent pin state and checks acknowledgement",async()=>{
    const service=TestBed.inject(SocketService);
    const send=spyOn(chrome.runtime,"sendMessage").and.callFake(((_request:unknown,cb:any)=>cb({ok:true})) as any);
    expect(await service.setPin(url,5,true)).toBeTrue();
    expect(send.calls.mostRecent().args[0] as any).toEqual({kind:"gotify-pin-set",url,id:5,pinned:true});
  });
  it("should be created", () => {
    const service: SocketService = TestBed.inject(SocketService);
    expect(service).toBeTruthy();
  });
});
