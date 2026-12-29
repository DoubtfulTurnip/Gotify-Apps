import { waitForAsync, ComponentFixture, TestBed } from "@angular/core/testing";
import {AppModule} from "../../app.module";

import {of} from "rxjs";
import {Message} from "../../models/message.model";
import { MessageViewComponent, loadDisplayOptions, persistDisplayOptions } from "./message-view.component";

describe("MessageViewComponent", () => {
  let component: MessageViewComponent;
  let fixture: ComponentFixture<MessageViewComponent>;

  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({imports: [AppModule]})
    .compileComponents();
  }));

  beforeEach(() => {
    fixture = TestBed.createComponent(MessageViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  describe("message behavior", () => {
    function bareComponent(api: any = {}): MessageViewComponent {
      return new MessageViewComponent({} as any, api, {} as any, {} as any, {} as any, {} as any, {} as any, {confirm: () => of(true)} as any, {} as any);
    }

    function message(id: number, priority: number, date: string): Message {
      return new Message().deserialize({id, priority, date, message: "body", extras: {}}).setURL("https://gotify.example");
    }

    it("sorts by date by default and stably by priority then date", () => {
      const target = bareComponent();
      target.viewMessages = [
        message(1, 5, "2024-01-01T00:00:00Z"),
        message(2, 1, "2024-03-01T00:00:00Z"),
        message(3, 5, "2024-02-01T00:00:00Z"),
      ];
      target.hidePreviews = false;
      expect(target.sortedMessages().map((item) => item.id)).toEqual([2, 3, 1]);
      target.sortMode = "priority";
      expect(target.sortedMessages().map((item) => item.id)).toEqual([3, 1, 2]);
    });

    it("deletes the selected object rather than a sorted-view index", () => {
      const api = {DeleteMessage: jasmine.createSpy().and.returnValue(of(undefined))};
      const target = bareComponent(api);
      const older = message(1, 0, "2024-01-01T00:00:00Z");
      const newer = message(2, 0, "2024-02-01T00:00:00Z");
      target.messages = [older, newer];
      target.url = "All";
      (target as any).sockets = {getSocket: () => ({GetToken: () => "token"}), markRead: () => undefined};
      target.DeleteMessage(newer);
      expect(target.messages).toEqual([older]);
    });

    it("defaults every optional display enhancement off and restores explicit settings", () => {
      const data = new Map<string,string>();
      const storage = {getItem: (key:string) => data.get(key) || null, setItem: (key:string, value:string) => {data.set(key,value);}};
      const defaults = loadDisplayOptions(storage);
      expect(Object.values(defaults)).toEqual([false,false,false,false,false,false]);
      persistDisplayOptions(storage, {...defaults, grouping:true, privatePreviews:true, autoImages:true});
      expect(loadDisplayOptions(storage)).toEqual({...defaults, grouping:true, privatePreviews:true, autoImages:true});
    });
    it("filters unread/high and keeps same-ID messages separate by server", () => {
      const target = bareComponent();
      const a = message(1, 9, "2024-01-01T00:00:00Z");
      const b = message(1, 1, "2024-01-02T00:00:00Z").setURL("https://other.example");
      target.viewMessages = [a,b];
      target.unreadByServer = {[a.url]: [1]};
      target.inboxFilter = "unread";
      expect(target.sortedMessages()).toEqual([a]);
      target.inboxFilter = "high";
      expect(target.sortedMessages()).toEqual([a]);
      expect(target.messageKey(a)).not.toEqual(target.messageKey(b));
    });
    it("does not delete without confirmation", () => {
      const api = {DeleteMessage: jasmine.createSpy()};
      const target = bareComponent(api);
      (target as any).confirmDialog = {confirm: () => of(false)};
      target.DeleteMessage(message(1, 0, "2024-01-01T00:00:00Z"));
      expect(api.DeleteMessage).not.toHaveBeenCalled();
    });
    it("deduplicates history and live delivery while grouping independently by application", () => {
      const target = bareComponent();
      target.url = "All";
      target.messages = [];
      const a = message(1, 5, "2024-01-01T00:00:00Z");
      const b = message(1, 5, "2024-01-02T00:00:00Z").setURL("https://other.example");
      a.appid = b.appid = 42;
      (target as any).AddMessage(a, a, b);
      expect(target.messages.length).toBe(2);
      target.groupByApp = true;
      expect(target.groups().length).toBe(2);
    });
    it("counts all persisted unread including unloaded rows and sends one exact per-app snapshot",async()=>{
      const target=bareComponent();
      target.url="All";target.messages=[];target.viewMessages=[];
      const url="https://gotify.example", other="https://other.example";
      target.unreadByServer={[url]:Array.from({length:64},(_,i)=>i+1),[other]:[1]};
      (target as any).unreadAppsByServer={[url]:Object.fromEntries(Array.from({length:64},(_,i)=>[i+1,i%2+1])),[other]:{1:1}};
      const sent=jasmine.createSpy().and.returnValue(Promise.resolve(true));
      (target as any).sockets={markReadMany:sent};(target as any).cdr={markForCheck:()=>{}};
      expect(target.totalUnread()).toBe(65);expect(target.appFilters().length).toBe(3);
      target.selectedApp=target.appFilters().find(app=>app.url===url&&app.id===1);
      expect(target.markScopeCount()).toBe(32);
      await target.markScopeRead();
      expect(sent).toHaveBeenCalledOnceWith([{url,ids:Array.from({length:32},(_,i)=>i*2+1)}]);
      target.selectedApp=null;
      await target.markScopeRead();
      expect(sent.calls.mostRecent().args[0]).toEqual([{url,ids:target.unreadByServer[url]},{url:other,ids:[1]}]);
    });
    it("selecting an app or All resets hidden legacy drawer selections",()=>{
      const target=bareComponent(),url="https://gotify.example";
      target.url=url;target.messages=[];
      const old=message(1,0,"2024-01-01T00:00:00Z");old.appid=3;target.messages=[old];
      const legacy=new Map([[{id:3},false]]);
      const reset=jasmine.createSpy().and.callFake(()=>{for(const app of legacy.keys())legacy.set(app,true);});
      (target as any).filterService={applicationFiltered:legacy,resetApplications:reset};
      (target as any).appPaging.set(url+":3",0);
      const app={key:url+":3",url,id:3,label:"App",count:1,icon:null};
      target.selectApp(app);expect(target.sortedMessages()).toEqual([old]);expect(reset).toHaveBeenCalled();
      target.selectApp(null);expect(target.sortedMessages()).toEqual([old]);
    });
    it("keeps remote media blocked until opted in for that message", () => {
      const target = bareComponent();
      const first = message(1, 0, "2024-01-01T00:00:00Z");
      first.extras = {"client::notification": {bigImageUrl: "https://example.com/image.png"}};
      const second = message(2, 0, "2024-01-01T00:00:00Z");
      expect(target.hasRemoteMedia(first)).toBeTrue();
      expect(target.mediaLoaded(first)).toBeFalse();
      target.loadMedia(first);
      expect(target.mediaLoaded(first)).toBeTrue();
      expect(target.mediaLoaded(second)).toBeFalse();
      (target as any).applyDisplayOptions({...target.display, autoImages:true});
      expect(target.mediaLoaded(second)).toBeTrue();
      (target as any).applyDisplayOptions({...target.display, autoImages:false});
      expect(target.mediaLoaded(second)).toBeFalse();
      expect(target.mediaLoaded(first)).toBeFalse();
    });
  });});