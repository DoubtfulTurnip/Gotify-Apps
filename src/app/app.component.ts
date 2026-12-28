import {AfterViewInit, Component, ElementRef, OnInit, ViewChild} from "@angular/core";
import {MatSidenav} from "@angular/material/sidenav";
import {ActivationEnd, Router} from "@angular/router";
import {filter, first} from "rxjs/operators";
import {environment} from "../environments/environment";
import {GotifySocket} from "./classes/gotify-socket";
import {AlertService} from "./services/alert.service";
import {ConfirmService} from "./services/confirm.service";
import {FilterService} from "./services/filter.service";
import {ScrollService} from "./services/scroll.service";
import {SidenavService} from "./services/sidenav.service";
import {SocketService} from "./services/socket.service";
import {ThemeService} from "./services/theme.service";
import {DisplayPreferencesService} from "./services/display-preferences.service";

export function readWindowMode(search: string, storage: Pick<Storage, "getItem" | "setItem">): boolean {
  if (new URLSearchParams(search).get("popout") === "1") {
    storage.setItem("gotify-detached-window", "1");
    return true;
  }
  return storage.getItem("gotify-detached-window") === "1";
}

@Component({
  standalone: false,
  selector: "app-root",
  styleUrls: ["./app.component.scss"],
  templateUrl: "./app.component.html",
})
export class AppComponent implements OnInit, AfterViewInit {
  public title = "gotify-ext";
  public currentURL = "";
  // The router rewrites the URL, so keep this window's mode across reloads
  // without sharing it with a separate toolbar popup or other windows.
  private readonly poppedOut = readWindowMode(window.location.search, sessionStorage);
  @ViewChild("sidenav") public sidenav: MatSidenav;
  @ViewChild("mgmt") public mgmtNav: MatSidenav;
  @ViewChild("scrollable", {read: ElementRef}) public scrollable: ElementRef<HTMLElement>;

  constructor(public sockets: SocketService, private sidenavService: SidenavService, private router: Router,
              public filterService: FilterService, private alert: AlertService, private scroll: ScrollService,
              public themeService: ThemeService, private confirmDialog: ConfirmService, public preferences: DisplayPreferencesService) {
  }

  public ngOnInit() {
    if (!environment.production) {
      this.alert.info("dev mode");
    }
    if (this.isPoppedOut()) {
      // The toolbar uses a compact preferred size; the detached window uses
      // its actual viewport, including when the user resizes it.
      document.body.classList.add("popped-out");
    }
    this.sockets.loadConnections().then(() => {
      // If there's only one server, just go there, otherwise view all
      if (this.sockets.getNumConnections() === 1) {
        this.sockets.initSocket().pipe(first()).subscribe((sock: GotifySocket) => {
          this.router.navigate([`/server/${this.encodeURL(sock.url)}`]);
        });
      } else if (this.sockets.getNumConnections() > 0) {
        this.router.navigate(["/server"]);
      }
    });

    // Getting what the header will be
    this.router.events.pipe(filter((event) => event instanceof ActivationEnd))
      .subscribe((e: ActivationEnd) => {
        if ((e.snapshot.routeConfig?.path || "").indexOf("server") === 0) {
          this.currentURL = e.snapshot.params.url ? decodeURIComponent(e.snapshot.params.url) : "Gotify - All";
        } else {
          this.currentURL = "";
        }
      });
  }

  private relevant(status: Record<string, {state: string; unread: number[]}>) {
    return this.currentURL && this.currentURL !== "Gotify - All" ? (status[this.currentURL] ? [status[this.currentURL]] : []) : Object.values(status);
  }
  public statusLabel(status: Record<string, {state: string; unread: number[]}>): string {
    const entries = this.relevant(status);
    if (!entries.length) return "Not connected";
    for (const [state, label] of [["permission", "Permission needed"], ["auth", "Sign-in required"], ["offline", "Offline"], ["backlog", "Catching up"], ["connecting", "Connecting"], ["polling", "Periodic checks"]]) {
      if (entries.some(e => e.state === state)) return label;
    }
    return "Live";
  }
  public hasProblem(status: Record<string, {state: string; unread: number[]}>): boolean {
    return this.relevant(status).some(e => ["permission", "auth", "offline", "backlog"].includes(e.state));
  }
  public unreadCount(status: Record<string, {state: string; unread: number[]}>): number {
    return this.relevant(status).reduce((n, entry) => n + entry.unread.length, 0);
  }
  public async grantPermission(url: string): Promise<void> {
    if (!await this.sockets.requestPermission(url)) this.alert.info("Access was not granted. The saved connection is unchanged.");
  }
  public ngAfterViewInit() {
    this.sidenavService.setSidenav(this.sidenav);
    this.sidenavService.setSidenav(this.mgmtNav, "mgmt");
    this.scroll.setScrollBarRef(this.scrollable.nativeElement);
  }

  /** True when this instance is already a popped-out window, so we don't offer to pop out again. */
  public isPoppedOut(): boolean {
    return this.poppedOut;
  }

  /** Open the extension UI in its own persistent window, like Bitwarden's pop-out. */
  public popOut(): void {
    const url = chrome.runtime.getURL("index.html?popout=1");
    chrome.windows.create({url, type: "popup", width: 680, height: 640}, () => {
      window.close();
    });
  }

  public encodeURL(url: string) {
    return encodeURIComponent(url);
  }

  public DeleteCurrentUrl() {
    this.confirmDialog.confirm({
      title: "Remove server",
      message: `Remove ${this.currentURL} from this extension? You'll need to add it again to reconnect.`,
      confirmLabel: "Remove",
    }).subscribe(async (confirmed) => {
      if (!confirmed) {
        return;
      }
      if (!await this.sockets.close(this.currentURL)) { this.alert.error(new Error("Removal failed"), "Unable to remove server"); return; }
      if (this.sockets.getNumConnections() > 0) {
        this.router.navigate(["/server"]);
      } else {
        this.router.navigate(["/add"]);
      }
      this.sidenavService.close("mgmt");
    });
  }
}
