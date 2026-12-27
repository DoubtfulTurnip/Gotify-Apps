import {Component, OnDestroy} from "@angular/core";
import {FormControl, Validators} from "@angular/forms";
import {Router} from "@angular/router";
import {firstValueFrom} from "rxjs";
import {GotifyAPIService} from "../../services/gotify-api.service";
import {SocketService} from "../../services/socket.service";
import {AlertService} from "../../services/alert.service";
import {DeliveryMode, normaliseServer, hostPattern, configSnippet, serverVersion, probeStream} from "./setup-helpers";

@Component({standalone: false, selector: "app-add-view", styleUrls: ["./add-view.component.scss"], templateUrl: "./add-view.component.html"})
export class AddViewComponent implements OnDestroy {
  public url = new FormControl("", [Validators.required]);
  public authType = new FormControl("token");
  public token = new FormControl("", [Validators.required]);
  public userName = new FormControl("", [Validators.required]);
  public password = new FormControl("", [Validators.required]);
  public appName = new FormControl("Gotify Notifications", [Validators.required]);
  public allowHttp = false;
  public submitting = false;
  public status = "";
  public statusKind: "info" | "success" | "error" = "info";
  public apiReady = false;
  public liveReady = false;
  public major: number | null = null;
  private connectedUrl = "";
  private testedToken = "";
  private destroyed = false;
  public copied = false;

  constructor(public sockets: SocketService, public gotifyAPI: GotifyAPIService, private alert: AlertService, private router: Router) {}

  public AnyFormControlInvalid(): boolean {
    try { normaliseServer(this.url.value); } catch (_) { return true; }
    if (this.insecure && !this.allowHttp) { return true; }
    return this.authType.value === "token" ? !(this.token.value || "").trim() :
      !(this.userName.value || "").trim() || !(this.appName.value || "").trim() || !this.password.value;
  }
  public get insecure(): boolean { return /^http:\/\//i.test(this.url.value || ""); }
  public get invalidUrl(): boolean {
    if (!this.url.value) { return false; }
    try { normaliseServer(this.url.value); return false; } catch (_) { return true; }
  }
  public get snippet(): string {
    try { return configSnippet(chrome.runtime.getURL("index.html"), this.major); } catch (_) { return ""; }
  }
  private permission(server: string): Promise<boolean> {
    return new Promise(resolve => {
      if (!chrome.permissions?.request) { resolve(false); return; }
      chrome.permissions.request({origins: [hostPattern(server)]}, granted => {
        if (chrome.runtime?.lastError) { resolve(false); } else { resolve(granted); }
      });
    });
  }
  public async Add() {
    if (this.AnyFormControlInvalid() || this.submitting) { return; }
    this.submitting = true; this.statusKind = "info"; this.status = "Checking your connection…";
    this.apiReady = this.liveReady = false;
    const server = normaliseServer(this.url.value);
    const tokenInput = (this.token.value || "").trim();
    const method = this.authType.value;
    const username = this.userName.value;
    const password = this.password.value;
    const name = (this.appName.value || "").trim();
    try {
      if (!await this.permission(server)) {
        this.statusKind = "error"; this.status = "Browser access was not granted. Try again and allow access to your Gotify server."; return;
      }
      if (this.destroyed) { return; }
      try {
        const version = await firstValueFrom(this.gotifyAPI.GetVersion(server));
        this.major = serverVersion(version?.version);
      } catch (_) { this.major = null; }
      if (this.destroyed) { return; }
      let token = tokenInput;
      if (method === "login") {
        const client = await firstValueFrom(this.gotifyAPI.GetClientToken(server, username, password, name));
        token = typeof client?.token === "string" ? client.token : "";
        // Keep the created client token for a retry; never store or display the password.
        this.password.reset("");
        this.authType.setValue("token");
        this.token.setValue(token);
      }
      if (!token) { throw new Error("Missing client token"); }
      const result = await firstValueFrom(this.gotifyAPI.TestMessages(server, token));
      if (!Array.isArray(result?.messages)) { throw new Error("Invalid Gotify response"); }
      if (this.destroyed) { return; }
      this.apiReady = true;
      this.connectedUrl = server; this.testedToken = token;
      this.status = "Message access works. Checking instant notifications…";
      this.liveReady = await probeStream(server, token);
      if (this.destroyed) { return; }
      this.statusKind = this.liveReady ? "success" : "info";
      this.status = this.liveReady ? "Connected! Instant notifications are ready." :
        "Message access works, but instant notifications are unavailable. You can enable them on the server or use periodic checks.";
    } catch (error) {
      this.statusKind = "error";
      this.status = error?.status === 401 ? "Sign-in failed. Check your credentials or use a client token." :
        error?.status === 403 ? "Access denied. Check your client token or the server's connection settings." :
        "Could not connect. Check the server address, certificate, network and the configuration below.";
    } finally { this.submitting = false; }
  }
  public async retryStream(): Promise<void> {
    if (!this.apiReady || this.submitting) { return; }
    this.submitting = true; this.status = "Checking instant notifications…"; this.statusKind = "info";
    try {
      this.liveReady = await probeStream(this.connectedUrl, this.testedToken);
      this.statusKind = this.liveReady ? "success" : "info";
      this.status = this.liveReady ? "Connected! Instant notifications are ready." :
        "Instant notifications are still unavailable. Check server settings or choose periodic checks.";
    } finally { this.submitting = false; }
  }
  public async finish(mode: DeliveryMode): Promise<void> {
    if (!this.apiReady || this.submitting || !this.testedToken || (mode === "live" && !this.liveReady)) { return; }
    this.submitting = true;
    try {
      if (!await this.sockets.open(this.connectedUrl, this.testedToken, mode)) {
        this.statusKind = "error"; this.status = "Unable to save your connection. Please try again."; return;
      }
      if (this.destroyed) { return; }
      this.token.reset(""); this.password.reset(""); this.testedToken = "";
      this.alert.info("Gotify connected");
      this.router.navigate(["/server/" + encodeURIComponent(this.connectedUrl)]);
    } catch (_) {
      this.statusKind = "error"; this.status = "Unable to save your connection. Please try again.";
    } finally { this.submitting = false; }
  }
  public reset(): void {
    this.apiReady = this.liveReady = false; this.testedToken = ""; this.connectedUrl = ""; this.status = ""; this.copied = false;
  }
  public async copyConfig(): Promise<void> {
    if (!this.snippet) { return; }
    try { await navigator.clipboard.writeText(this.snippet); this.copied = true; }
    catch (_) { this.copied = false; }
  }
  public ngOnDestroy(): void { this.destroyed = true; this.testedToken = ""; }
}
