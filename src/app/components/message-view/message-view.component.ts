import {ChangeDetectorRef, Component, OnDestroy, OnInit, ViewChild} from "@angular/core";
import {ActivatedRoute} from "@angular/router";
import {Subject} from "rxjs";
import {takeUntil} from "rxjs/operators";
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

import {DisplayOptions, DisplayPreferencesService, loadDisplayOptions} from "../../services/display-preferences.service";
export {loadDisplayOptions, persistDisplayOptions} from "../../services/display-preferences.service";

@Component({
  standalone: false,
  selector: "app-message-view",
  styleUrls: ["./message-view.component.scss"],
  templateUrl: "./message-view.component.html",
})
export class MessageViewComponent implements OnInit, OnDestroy {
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
    if (!options.filters) this.resetFilters();
  }
  public resetFilters(): void {
    this.search = ""; this.inboxFilter = "all"; this.sortMode = "date"; this.urgencyFilter = "all";
  }
  public hasActiveFilters(): boolean {
    return !!this.search.trim() || this.inboxFilter !== "all" || this.urgencyFilter !== "all";
  }
  public hasUnreadShown(): boolean { return this.sortedMessages().some(message => this.isUnread(message)); }
  public collapsedGroups = new Set<string>();

  public url: string;
  public messages: Message[];
  public viewMessages: Message[] = [];
  public showLoadMore = true;
  public numLoading = 0;
  public loadFailed = false;
  public sortMode: "date" | "priority" = "date";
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
    this.routeSubscription = this.route.params.subscribe((params) => {
      this.destroy$.next(true);
      this.messages = [];
      this.numLoading = 0;
      this.loadFailed = false;
      this.isInitialLoad = true;
      this.url = params.url ? decodeURIComponent(params.url) : "All";
      this.oldestMsgPerServer.clear();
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
        this.cdr.detectChanges();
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
            this.filterMessages();
            this.cdr.detectChanges();
          }, (err) => this.alert.error(err, `Unable to delete all messages for ${res.url}`));
        });
      } else {
        this.gotifyAPI.DeleteAllMessages(this.url, this.sockets.getSocket(this.url).GetToken()).subscribe(() => {
          this.messages = [];
          this.sockets.markRead(this.url);
          this.filterMessages();
          this.cdr.detectChanges();
        }, (err) => this.alert.error(err, `Unable to delete all messages`));
      }
    });
  }

  private filterMessages() {
    this.showLoadMore = !Array.from(this.oldestMsgPerServer.values()).every((val) => {
      return val === 0;
    });

    if (this.url === "All") {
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
    return this.viewMessages
      .filter(message => (this.inboxFilter !== "unread" || this.isUnread(message) || this.isExpanded(message)) && (this.inboxFilter !== "high" || message.priority >= 5))
      .filter(message => !this.search.trim() || (!this.hidePreviews && [message.title, message.message, this.appName(message)].join(" ").toLowerCase().includes(this.search.trim().toLowerCase())) || (this.hidePreviews && this.appName(message).toLowerCase().includes(this.search.trim().toLowerCase())))
      .filter((message) => this.urgencyFilter === "all" || this.priorityTier(message.priority) === this.urgencyFilter)
      .map((message, index) => ({message, index})).sort((a, b) => {
      const dateDelta = new Date(b.message.date).getTime() - new Date(a.message.date).getTime();
      const result = this.sortMode === "priority"
        ? (b.message.priority || 0) - (a.message.priority || 0) || dateDelta
        : dateDelta;
      return result || a.index - b.index;
    }).map(({message}) => message);
  }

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
  public markRead(message: Message): void { this.sockets.markRead(message.url, message.id); }
  public markVisibleRead(): void { for (const message of this.sortedMessages()) if (this.isUnread(message)) this.markRead(message); }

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