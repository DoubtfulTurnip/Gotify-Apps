import {ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit} from "@angular/core";
import {ActivatedRoute} from "@angular/router";
import {Subject,Subscription,from,of} from "rxjs";
import {takeUntil,mergeMap,map,catchError,finalize} from "rxjs/operators";
import {GotifySocket} from "../../classes/gotify-socket";
import {Application} from "../../models/application.model";
import {BulkMessages} from "../../models/bulk-messages.model";
import {Message} from "../../models/message.model";
import {AlertService} from "../../services/alert.service";
import {ConfirmService} from "../../services/confirm.service";
import {FilterService} from "../../services/filter.service";
import {GotifyAPIService} from "../../services/gotify-api.service";
import {ScrollService} from "../../services/scroll.service";
import {SocketService} from "../../services/socket.service";

import {DisplayOptions, DisplayPreferencesService, loadDisplayOptions, SortMode} from "../../services/display-preferences.service";
import {MAX_PINS,PinRef,pinKey,restorePins,setPin} from "../../classes/pins";
export {loadDisplayOptions, persistDisplayOptions} from "../../services/display-preferences.service";

@Component({
  standalone: false,
  selector: "app-message-view",
  styleUrls: ["./message-view.component.scss"],
  templateUrl: "./message-view.component.html",
})
export class MessageViewComponent implements OnInit, OnDestroy {
  public selectedApp: {key:string; url:string; id:number; label:string; icon:string|null; count:number} | null = null;
  public showMoreApps = false;
  public pinnedOnly=false;
  public showInboxActions=false;
  public showAppPins=false;
  private appPins:PinRef[]=this.readAppPins();
  private readAppPins():PinRef[]{try{return restorePins(JSON.parse(localStorage.getItem("gotify-pinned-apps-v1")||"[]"));}catch{return [];}}
  @HostListener("window:storage",["$event"])
  public syncAppPins(event:StorageEvent):void {if(event.key==="gotify-pinned-apps-v1"||event.key===null){this.appPins=this.readAppPins();this.cdr.markForCheck();}}
  public isAppPinned(app:PinRef):boolean{return this.appPins.some(p=>p.url===app.url&&p.id===app.id);}
  public toggleAppPin(app:PinRef):void{
    try {
      const next=setPin(this.readAppPins(),app,!this.isAppPinned(app));
      if(!next)throw new Error();
      localStorage.setItem("gotify-pinned-apps-v1",JSON.stringify(next));this.appPins=next;this.pinFeedback="";
    }catch{this.pinFeedback="Could not save pinned application. Try again.";}
  }
  public availableApps():{key:string;url:string;id:number;label:string}[]{
    const apps=new Map<string,{key:string;url:string;id:number;label:string}>();
    for(const [key,label] of this.appNames){const i=key.lastIndexOf(":"),url=key.slice(0,i),id=Number(key.slice(i+1));if(this.url==="All"||url===this.url)apps.set(key,{key,url,id,label});}
    for(const p of this.appPins){const key=p.url+":"+p.id;if((this.url==="All"||p.url===this.url)&&!apps.has(key))apps.set(key,{...p,key,label:"Application "+p.id});}
    return [...apps.values()].sort((a,b)=>a.label.localeCompare(b.label)||a.url.localeCompare(b.url)||a.id-b.id);
  }
  public pinLoading=false;
  public pinFailed=false;
  public pinFeedback="";
  public missingPins:PinRef[]=[];
  private pins:PinRef[]=[];
  private pinMessages=new Map<string,Message>();
  private pinPending=new Set<string>();
  private pinSubscription?:Subscription;
  private sortSubscription?:Subscription;
  public markingRead = false;
  private unreadAppsByServer: Record<string, Record<number,number>> = {};
  private appPaging = new Map<string, number>();
  // For keeping track of paging per server
  private oldestMsgPerServer = new Map<string, number>();
  private destroy$: Subject<boolean> = new Subject<boolean>();
  private isInitialLoad = true;

  private appIcons = new Map<string, string>();
  private appNames = new Map<string, string>();
  private allowedMedia = new Set<string>();
  private routeSubscription: any;
  private preferenceSubscription: any;
  public unreadByServer: Record<string, number[]> = {};
  public search = "";
  public inboxFilter: "all" | "unread" | "high" = "all";
  public display = loadDisplayOptions(localStorage);
  public hidePreviews = this.display.privatePreviews;
  public groupByApp = this.display.grouping;
  private applyDisplayOptions(options: DisplayOptions): void {
    if (this.display.autoImages && !options.autoImages) this.allowedMedia.clear();
    this.display = options;
    this.hidePreviews = options.privatePreviews;
    this.groupByApp = options.grouping;
    if (!options.filters) this.resetAdvancedFilters();
  }
  public resetFilters(): void {
    this.selectApp(null);
    this.resetAdvancedFilters();
  }
  private resetAdvancedFilters(): void {
    this.search = ""; this.inboxFilter = "all"; this.urgencyFilter = "all";
  }
  public hasActiveFilters(): boolean {
    return this.pinnedOnly || !!this.selectedApp || !!this.search.trim() || this.inboxFilter !== "all" || this.urgencyFilter !== "all";
  }
  public collapsedGroups = new Set<string>();

  public url: string;
  public messages: Message[];
  public viewMessages: Message[] = [];
  public showLoadMore = true;
  public numLoading = 0;
  public loadFailed = false;
  public sortMode: SortMode = "date";
  public urgencyFilter: "all" | "urgent" | "high" | "normal" = "all";
  private expandedMessages = new Set<string>();

  constructor(private route: ActivatedRoute, private gotifyAPI: GotifyAPIService, private sockets: SocketService,
              private alert: AlertService, private filterService: FilterService, private scroll: ScrollService,
              private cdr: ChangeDetectorRef, private confirmDialog: ConfirmService, private preferences: DisplayPreferencesService) {
  }

  public ngOnInit() {
    this.preferenceSubscription = this.preferences.changes$.subscribe(options => {
      this.applyDisplayOptions(options);
      this.cdr.markForCheck();
    });
    this.sortSubscription=this.preferences.sort$.subscribe(mode=>{this.sortMode=mode;this.cdr.markForCheck();});
    this.routeSubscription = this.route.params.subscribe((params) => {
      this.destroy$.next(true);
      this.messages = [];
      this.numLoading = 0;
      this.loadFailed = false;
      this.isInitialLoad = true;
      this.url = params.url ? decodeURIComponent(params.url) : "All";
      this.oldestMsgPerServer.clear();
      this.appPaging.clear();
      this.selectedApp = null;
      this.pinnedOnly=false;
      this.stopPinLoad();
      this.pinMessages.clear();
      this.missingPins=[];
      this.showMoreApps = false;
      this.expandedMessages.clear();
      this.allowedMedia.clear();
      this.appIcons.clear();
      this.appNames.clear();
      this.LoadMessages();
      this.loadAppIcons();
      this.sockets.messages$.pipe(takeUntil(this.destroy$)).subscribe(msg => {
        if (this.url === "All" || msg.url === this.url) {
          this.AddMessage(msg);
          this.cdr.detectChanges();
        }
      });
      this.sockets.status$.pipe(takeUntil(this.destroy$)).subscribe(status => {
        this.unreadByServer = Object.fromEntries(Object.entries(status).map(([url, value]) => [url, value.unread]));
        this.unreadAppsByServer = Object.fromEntries(Object.entries(status).map(([url,value])=>[url,value.unreadApps||{}]));
        this.cdr.detectChanges();
      });

      this.sockets.pins$.pipe(takeUntil(this.destroy$)).subscribe(pins=>{
        this.pins=pins;this.missingPins=this.missingPins.filter(pin=>this.isPinned(pin));
        for(const [key,message] of this.pinMessages) if(!this.isPinned(message))this.pinMessages.delete(key);
        if(this.pinnedOnly) this.loadPinned(false);
        this.cdr.markForCheck();
      });
      this.filterService.changed$.pipe(takeUntil(this.destroy$)).subscribe(() => {
        this.filterMessages();
        this.cdr.detectChanges();
      });
    });
  }

  public ngOnDestroy(): void {
    this.destroy$.next(true);
    this.routeSubscription?.unsubscribe();
    this.preferenceSubscription?.unsubscribe();
    this.sortSubscription?.unsubscribe();
    this.stopPinLoad();
    this.destroy$.complete();
  }

  private AddMessage(...msgs: Message[]) {
    const unique = new Map(this.messages.map(msg => [this.messageKey(msg), msg]));
    for (const msg of msgs) unique.set(this.messageKey(msg), msg);
    this.messages = Array.from(unique.values());
    this.filterMessages();
  }

  public getAppIcon(message: Message): string | null {
    return this.appIcons.get(`${message.url}:${message.appid}`) || null;
  }

  private loadAppIcons() {
    const storeIcons = (apps: Application[], token: string) => {
      for (const app of apps) {
        this.appNames.set(`${app.url}:${app.id}`, app.name);
        if (!app.image) { continue; }
        const base = app.image.startsWith("http") ? app.image : `${app.url}/${app.image.replace(/^\//, "")}`;
        const safe = Message.safeHttpUrl(base);
        if (safe) {
          const target = new URL(safe);
          if (!target.username && !target.password && target.origin === new URL(app.url).origin) this.appIcons.set(`${app.url}:${app.id}`, safe);
        }
      }
      if(this.selectedApp) {
        const key=this.selectedApp.key;
        this.selectedApp={...this.selectedApp,label:this.appNames.get(key)||this.selectedApp.label,icon:this.appIcons.get(key)||null};
      }
      this.cdr.detectChanges();
    };
    if (this.url === "All") {
      this.sockets.initSocket().pipe(takeUntil(this.destroy$)).subscribe((res: GotifySocket) => {
        const token = res.GetToken();
        this.gotifyAPI.GetApplications(res.GetURL(), token).pipe(takeUntil(this.destroy$)).subscribe((apps) => storeIcons(apps, token));
      });
    } else {
      const socket = this.sockets.getSocket(this.url);
      if (!socket) return;
      const token = socket.GetToken();
      this.gotifyAPI.GetApplications(this.url, token).pipe(takeUntil(this.destroy$)).subscribe((apps) => storeIcons(apps, token));
    }
  }

  private LoadMessages() {
    this.loadFailed = false;
    if (this.selectedApp) {
      const app = this.selectedApp;
      const socket = this.sockets.getSocket(app.url);
      const since = this.appPaging.get(app.key) ?? Number.MAX_SAFE_INTEGER;
      if (!since || !socket) return;
      this.numLoading++;
      this.gotifyAPI.GetMessages(app.url,socket.GetToken(),since,app.id).pipe(takeUntil(this.destroy$)).subscribe(msgs=>{
        this.AddMessage(...msgs.messages);
        this.appPaging.set(app.key,msgs.paging.since);
        this.filterMessages();this.decrementLoadingCount();this.cdr.detectChanges();
      },err=>{this.loadFailed=true;this.decrementLoadingCount();this.alert.error(err,"Unable to load application messages");});
      return;
    }
    if (this.url === "All") {
      this.sockets.initSocket().pipe(takeUntil(this.destroy$)).subscribe((res: GotifySocket) => {
        this.numLoading++;
        const since = this.oldestMsgPerServer.get(res.GetURL()) ?? Number.MAX_SAFE_INTEGER;
        if (!since) { this.numLoading--; return; }
        this.gotifyAPI.GetMessages(res.GetURL(), res.GetToken(), since)
          .pipe(takeUntil(this.destroy$)).subscribe((msgs: BulkMessages) => {
            this.AddMessage(...msgs.messages);
            this.oldestMsgPerServer.set(res.GetURL(), msgs.paging.since);
            this.filterMessages();
            this.decrementLoadingCount();
            this.cdr.detectChanges();
          }, (err) => { this.loadFailed = true; this.decrementLoadingCount(); this.alert.error(err, "Unable to load previous messages"); });
      });
    } else {
      const since = this.oldestMsgPerServer.get(this.url) ?? Number.MAX_SAFE_INTEGER;
      if (!since || !this.sockets.getSocket(this.url)) return;
      this.numLoading++;
      this.gotifyAPI.GetMessages(this.url, this.sockets.getSocket(this.url).GetToken(), since)
        .pipe(takeUntil(this.destroy$)).subscribe((msgs: BulkMessages) => {
          this.AddMessage(...msgs.messages);
          this.oldestMsgPerServer.set(this.url, msgs.paging.since);
          this.filterMessages();
          this.decrementLoadingCount();
          this.cdr.detectChanges();
        }, (err) => { this.loadFailed = true; this.decrementLoadingCount(); this.alert.error(err, "Unable to load previous messages"); });
    }
  }

  public DeleteMessage(msg: Message) {
    this.confirmDialog.confirm({title: "Delete notification", message: "Permanently delete this message from Gotify? This cannot be undone.", confirmLabel: "Delete"})
      .subscribe(confirmed => { if (!confirmed) return;
    this.gotifyAPI.DeleteMessage(msg.url, this.sockets.getSocket(msg.url).GetToken(), msg.id).subscribe(() => {
      this.messages = this.messages.filter(candidate => this.messageKey(candidate) !== this.messageKey(msg));
      this.markRead(msg);
      this.pinMessages.delete(pinKey(msg));
      if(this.isPinned(msg)) void this.setMessagePin(msg,false);
      this.filterMessages();
    }, (err) => this.alert.error(err, "Unable to delete message"));
    });
  }

  public DeleteAllMessages() {
    const target = this.url === "All" ? "every connected server" : this.url;
    this.confirmDialog.confirm({
      title: "Clear all messages",
      message: `Permanently delete all messages for ${target}? This can't be undone.`,
      confirmLabel: "Clear all",
    }).subscribe((confirmed) => {
      if (!confirmed) {
        return;
      }
      if (this.url === "All") {
        this.sockets.initSocket().pipe(takeUntil(this.destroy$)).subscribe((res: GotifySocket) => {
          this.gotifyAPI.DeleteAllMessages(res.GetURL(), res.GetToken()).subscribe(() => {
            // Maybe there's a nicer way of doing this. idk right now
            this.messages = this.messages.filter((msg) => {
              return msg.url !== res.GetURL();
            });
            this.sockets.markRead(res.GetURL());
            void this.clearServerPins(res.GetURL());
            this.filterMessages();
            this.cdr.detectChanges();
          }, (err) => this.alert.error(err, `Unable to delete all messages for ${res.url}`));
        });
      } else {
        this.gotifyAPI.DeleteAllMessages(this.url, this.sockets.getSocket(this.url).GetToken()).subscribe(() => {
          this.messages = [];
          this.sockets.markRead(this.url);
          void this.clearServerPins(this.url);
          this.filterMessages();
          this.cdr.detectChanges();
        }, (err) => this.alert.error(err, `Unable to delete all messages`));
      }
    });
  }

  private filterMessages() {
    this.showLoadMore = this.pinnedOnly ? false : this.selectedApp ? this.appPaging.get(this.selectedApp.key) !== 0 :
      !Array.from(this.oldestMsgPerServer.values()).every(val=>val===0);

    if (this.url === "All" || this.selectedApp) {
      this.viewMessages = this.messages;
      return;
    }
    const acceptedApps = [];
    for (const app of this.filterService.applicationFiltered.entries()) {
      if (app[1] === true) {
        acceptedApps.push(app[0].id);
      }
    }
    this.viewMessages = this.messages.filter(element => !this.filterService.applicationFiltered.size || acceptedApps.includes(element.appid));
  }

  private decrementLoadingCount() {
    this.numLoading--;
    if (!this.isInitialLoad && this.numLoading === 0) {
      // For some reason, if this is done instantly it doesn't work ¯\_(ツ)_/¯
      setTimeout(() => {
        this.scroll.scrollToBottom();
      }, 1);
    }
  }

  public LoadMore() {
    this.isInitialLoad = false;
    this.LoadMessages();
  }

  public sortedMessages(): Message[] {
    const source=this.pinnedOnly?[...this.pinMessages.values()].filter(message=>this.isPinned(message)):this.viewMessages;
    return source
      .filter(message => !this.selectedApp || this.selectedApp.url===message.url && this.selectedApp.id===message.appid)
      .filter(message => (this.inboxFilter !== "unread" || this.isUnread(message) || this.isExpanded(message)) && (this.inboxFilter !== "high" || message.priority >= 5))
      .filter(message => !this.search.trim() || (!this.hidePreviews && [message.title, message.message, this.appName(message)].join(" ").toLowerCase().includes(this.search.trim().toLowerCase())) || (this.hidePreviews && this.appName(message).toLowerCase().includes(this.search.trim().toLowerCase())))
      .filter((message) => this.urgencyFilter === "all" || this.priorityTier(message.priority) === this.urgencyFilter)
      .map((message, index) => ({message, index})).sort((a, b) => {
      const dateDelta = new Date(b.message.date).getTime() - new Date(a.message.date).getTime();
      const result = this.sortMode === "priority"
        ? (b.message.priority || 0) - (a.message.priority || 0) || dateDelta
        : this.sortMode==="oldest" ? -dateDelta : this.sortMode==="unread" ? Number(this.isUnread(b.message))-Number(this.isUnread(a.message))||dateDelta : dateDelta;
      return result || a.index - b.index;
    }).map(({message}) => message);
  }

  public changeSort(mode:SortMode):void {
    if(!this.preferences.updateSort(mode)) this.pinFeedback="Could not save sort order. Try again.";
    else this.pinFeedback="";
  }
  public pinnedCount():number {return this.scopedPins().length;}
  private scopedPins():PinRef[] {return this.pins.filter(pin=>this.url==="All"||this.url===pin.url);}
  public isPinned(pin:PinRef):boolean {return this.pins.some(p=>p.url===pin.url&&p.id===pin.id);}
  public pinBusy(pin:PinRef):boolean {return this.pinPending.has(pinKey(pin));}
  public async setMessagePin(pin:PinRef,pinned:boolean):Promise<void>{
    const key=pinKey(pin);
    if(this.pinPending.has(key))return;
    if(pinned&&this.pins.length>=MAX_PINS) {this.pinFeedback="You can pin up to "+MAX_PINS+" notifications. Unpin one first.";return;}
    this.pinFeedback="";
    this.pinPending.add(key);
    try {
      if(!await this.sockets.setPin(pin.url,pin.id,pinned)) this.pinFeedback="Could not save pin. Try again.";
    } catch {this.pinFeedback="Could not save pin. Try again.";}
    finally {this.pinPending.delete(key);this.cdr.markForCheck();}
  }
  private async clearServerPins(url:string):Promise<void>{
    try {
      if(this.pins.some(p=>p.url===url) && !await this.sockets.clearPins(url)) this.pinFeedback="Could not remove pins for deleted notifications.";
    } catch {this.pinFeedback="Could not remove pins for deleted notifications.";}
  }
  public togglePinned():void {
    const entering=!this.pinnedOnly;
    this.selectApp(null);
    this.resetAdvancedFilters();
    this.pinnedOnly=entering;
    this.filterMessages();
    if(entering)this.loadPinned();
  }
  private stopPinLoad():void {this.pinSubscription?.unsubscribe();this.pinLoading=false;}
  public loadPinned(refresh=true):void {
    this.stopPinLoad();
    if(!this.pinnedOnly)return;
    if(refresh){this.pinMessages.clear();this.missingPins=[];}
    const refs=this.scopedPins().filter(pin=>!this.pinMessages.has(pinKey(pin))&&!this.missingPins.some(m=>pinKey(m)===pinKey(pin)));
    this.pinFailed=false;
    if(!refs.length)return;
    this.pinLoading=true;
    this.pinSubscription=from(refs).pipe(
      mergeMap(pin=>{
        const socket=this.sockets.getSocket(pin.url);
        return (socket?this.gotifyAPI.GetPinnedMessage(pin.url,socket.GetToken(),pin.id).pipe(map(message=>({pin,message,failed:false})),catchError(()=>of({pin,message:null,failed:true}))):of({pin,message:null,failed:true}));
      },4),
      takeUntil(this.destroy$),
      finalize(()=>{this.pinLoading=false;this.cdr.markForCheck();})
    ).subscribe(result=>{
      if(!this.isPinned(result.pin))return;
      if(result.failed)this.pinFailed=true;
      else if(result.message)this.pinMessages.set(pinKey(result.pin),result.message);
      else this.missingPins.push(result.pin);
      this.cdr.markForCheck();
    });
  }
  public trackPin=(_:number,pin:PinRef)=>pinKey(pin);
  public trackGroup = (_: number, group: {key: string}) => group.key;
  public trackMessage = (_: number, message: Message) => this.messageKey(message);

  public messageKey(message: Message): string {
    return message.url + ":" + message.id;
  }

  /** True when the message text already embeds an image via markdown, so the
   *  dedicated bigImageUrl box would just be showing the same picture twice. */
  public hasInlineImage(message: Message): boolean {
    return message.isMarkdown() && /!\[[^\]]*\]\([^)]+\)/.test(message.message || "");
  }

  public priorityTier(priority: number): "urgent" | "high" | "normal" {
    if ((priority || 0) >= 8) { return "urgent"; }
    if ((priority || 0) >= 5) { return "high"; }
    return "normal";
  }

  public isLong(message: Message): boolean {
    return (message.message || "").length > 600 || (message.message || "").split("\n").length > 10;
  }

  public isExpanded(message: Message): boolean {
    return this.expandedMessages.has(this.messageKey(message));
  }

  public toggleExpanded(message: Message): void {
    const key = this.messageKey(message);
    if (this.expandedMessages.has(key)) this.expandedMessages.delete(key);
    else { this.expandedMessages.add(key); this.markRead(message); }
  }

  public appName(message: Message): string { return this.appNames.get(message.url + ":" + message.appid) || "Application " + message.appid; }
  public preview(message: Message): string {
    if (this.hidePreviews) return "Preview hidden";
    return (message.message || "").replace(/!\[[^\]]*\]\([^)]+\)/g, "[Image]").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
  }
  public isUnread(message: Message): boolean { return this.unreadByServer[message.url]?.includes(message.id) || false; }
  public markRead(message: Message): void {
    void Promise.resolve(this.sockets.markRead(message.url,message.id)).then(ok=>{
      if (ok===false) this.alert.error(new Error("Read state was not saved"),"Unable to mark notification as read");
    });
  }

  private scopeEntries(): [string,number[]][] {
    return Object.entries(this.unreadByServer).filter(([url])=>this.url==="All"||url===this.url);
  }
  private unreadAppId(url:string,id:number): number | undefined {
    return this.unreadAppsByServer[url]?.[id] || this.messages?.find(m=>m.url===url&&m.id===id)?.appid || undefined;
  }
  public totalUnread(): number {return this.scopeEntries().reduce((sum,[,ids])=>sum+ids.length,0);}
  public unknownUnread(): number {return this.scopeEntries().reduce((sum,[url,ids])=>sum+ids.filter(id=>!this.unreadAppId(url,id)).length,0);}
  public appFilters(): {key:string;url:string;id:number;label:string;icon:string|null;count:number}[] {
    const groups = new Map<string,{key:string;url:string;id:number;label:string;icon:string|null;count:number}>();
    for (const [url,ids] of this.scopeEntries()) for (const id of ids) {
      const appid=this.unreadAppId(url,id);
      if (!appid) continue;
      const key=url+":"+appid;
      if (!groups.has(key)) groups.set(key,{key,url,id:appid,label:this.appNames.get(key)||"Application "+appid,icon:this.appIcons.get(key)||null,count:0});
      groups.get(key).count++;
    }
    for(const p of this.appPins){
      if(this.url!=="All"&&p.url!==this.url)continue;
      const key=p.url+":"+p.id;
      if(this.appNames.has(key)&&!groups.has(key))groups.set(key,{key,url:p.url,id:p.id,label:this.appNames.get(key),icon:this.appIcons.get(key)||null,count:0});
    }
    if (this.selectedApp && !groups.has(this.selectedApp.key)) groups.set(this.selectedApp.key,{...this.selectedApp,count:0});
    return [...groups.values()].sort((a,b)=>Number(this.isAppPinned(b))-Number(this.isAppPinned(a))||a.label.localeCompare(b.label)||a.url.localeCompare(b.url)||a.id-b.id);
  }
  public appLimit(): number {
    return Math.max(3,Math.floor((Math.min(window.innerWidth,820)-34)/64)-2);
  }
  @HostListener("window:resize")
  public resizeAppFilters(): void {this.cdr.markForCheck();}
  public visibleAppFilters(): ReturnType<MessageViewComponent["appFilters"]> {
    const apps=this.appFilters(), limit=this.appLimit();
    if (this.showMoreApps || apps.length<=limit+1) return apps;
    const selected=apps.find(app=>app.key===this.selectedApp?.key);
    return selected && !apps.slice(0,limit).some(app=>app.key===selected.key) ?
      [...apps.slice(0,limit-1),selected] : apps.slice(0,limit);
  }
  public forgetAppIcon(key:string):void {
    this.appIcons.delete(key);
    if(this.selectedApp?.key===key) this.selectedApp={...this.selectedApp,icon:null};
  }
  public trackApp=(_:number,app:{key:string})=>app.key;
  public selectApp(app: MessageViewComponent["selectedApp"]): void {
    // The visible app bar is the primary navigation. Reset the old drawer's
    // temporary multi-app selection so it cannot invisibly hide a chosen app.
    this.filterService.resetApplications?.();
    const wasPinned=this.pinnedOnly;
    this.pinnedOnly=false;
    if(wasPinned)this.stopPinLoad();
    if (!wasPinned && this.selectedApp?.key===app?.key) return;
    this.selectedApp=app;
    this.filterMessages();
    if (app && !this.appPaging.has(app.key)) { this.isInitialLoad=true;this.LoadMessages(); }
  }
  public markScopeCount(): number {
    return this.scopeEntries().reduce((sum,[url,ids])=>sum+ids.filter(id=>this.readScopeIncludes(url,id)).length,0);
  }
  private readScopeIncludes(url:string,id:number):boolean {
    if(this.pinnedOnly)return this.isPinned({url,id});
    return !this.selectedApp||url===this.selectedApp.url&&this.unreadAppId(url,id)===this.selectedApp.id;
  }
  public async markScopeRead(): Promise<void> {
    if(this.markingRead) return;
    const groups=this.scopeEntries().map(([url,ids])=>({url,ids:ids.filter(id=>this.readScopeIncludes(url,id))})).filter(g=>g.ids.length);
    if(!groups.length) return;
    this.markingRead=true;
    try {
      if(!await this.sockets.markReadMany(groups)) this.alert.error(new Error("Read state was not saved"),"Unable to mark notifications as read");
    } catch {
      this.alert.error(new Error("Read state was not saved"),"Unable to mark notifications as read");
    } finally {this.markingRead=false;this.cdr.markForCheck();}
  }

  public hasRemoteMedia(message: Message): boolean { return !!message.bigImageUrl() || this.hasInlineImage(message); }
  public mediaLoaded(message: Message): boolean { return this.display.autoImages || this.allowedMedia.has(this.messageKey(message)); }
  public loadMedia(message: Message): void { this.allowedMedia.add(this.messageKey(message)); }
  public toggleGroup(key: string): void { if (this.collapsedGroups.has(key)) this.collapsedGroups.delete(key); else this.collapsedGroups.add(key); }
  public groups(): {key: string; label: string; entries: Message[]}[] {
    const entries = this.sortedMessages();
    if (!this.groupByApp) return [{key: "all", label: "", entries}];
    const grouped = new Map<string, {key: string; label: string; entries: Message[]}>();
    for (const message of entries) {
      const key = message.url + ":" + message.appid;
      if (!grouped.has(key)) grouped.set(key, {key, label: this.appName(message), entries: []});
      grouped.get(key).entries.push(message);
    }
    return Array.from(grouped.values());
  }

  public priorityLabel(priority: number): string {
    if (priority >= 8) { return "Urgent " + priority; }
    if (priority >= 5) { return "High " + priority; }
    return "Priority " + (priority || 0);
  }

  public openUrl(url: string | null): void {
    const safe = Message.safeHttpUrl(url);
    if (!safe) { return; }
    const opened = window.open(safe, "_blank", "noopener,noreferrer");
    if (opened) { opened.opener = null; }
  }

  public copyMessage(message: Message): void {
    if (!navigator.clipboard?.writeText) {
      this.alert.error(new Error("Clipboard access is unavailable"), "Unable to copy message");
      return;
    }
    navigator.clipboard.writeText(message.message || "")
      .catch(() => this.alert.error(new Error("Clipboard access was denied"), "Unable to copy message"));
  }

  public downloadImage(message: Message): void {
    const url = message.bigImageUrl();
    if (!url || typeof chrome === "undefined" || !chrome.downloads?.download) { return; }
    chrome.downloads.download({url, saveAs: true}, () => {
      if (chrome.runtime?.lastError) {
        this.alert.error(new Error(chrome.runtime.lastError.message), "Unable to download image");
      }
    });
  }
}