import {Injectable} from "@angular/core";
import {defer, from} from "rxjs";
import {Application} from "../models/application.model";
import {BulkMessages} from "../models/bulk-messages.model";
import {ClientResponse} from "../models/client-response.model";
import {Message} from "../models/message.model";

@Injectable({providedIn: "root"})
export class GotifyAPIService {
  /** Never send a credential through an HTTP redirect or URL query parameter. */
  private request<T>(url: string, method: string, headers: Record<string, string> = {}, body?: object) {
    return defer(() => from(this.send<T>(url, method, headers, body)));
  }
  private async send<T>(url: string, method: string, headers: Record<string, string>, body?: object): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 12000);
    try {
      const response = await fetch(url, {method, headers, redirect: "error", credentials: "omit", cache: "no-store", signal: abort.signal,
        ...(body === undefined ? {} : {body: JSON.stringify(body)})});
      if (!response.ok) {
        const error = new Error("The server returned HTTP " + response.status + ".");
        Object.assign(error, {status: response.status});
        throw error;
      }
      if (method === "DELETE" || response.status === 204) { return undefined as T; }
      try { return await response.json() as T; } catch (_) { throw new Error("The server did not return a valid JSON response."); }
    } finally { clearTimeout(timer); }
  }
  private tokenHeaders(token: string) { return {"X-Gotify-Key": token}; }
  public GetVersion(url: string) { return this.request<{version: string}>(url + "/version", "GET"); }
  public GetClientToken(url: string, username: string, password: string, appName: string) {
    const bytes = new TextEncoder().encode(username + ":" + password);
    const basic = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
    return this.request<ClientResponse>(url + "/client", "POST", {
      Authorization: "Basic " + basic, "Content-Type": "application/json",
    }, {name: appName});
  }
  public TestMessages(url: string, token: string) {
    return this.request<BulkMessages>(url + "/message?limit=1", "GET", this.tokenHeaders(token));
  }
  public GetMessages(url: string, token: string, since = Number.MAX_SAFE_INTEGER, appId?: number) {
    return defer(async () => {
      const path = appId === undefined ? "/message" : "/application/" + encodeURIComponent(appId) + "/message";
      const msgs = await this.send<BulkMessages>(url + path + "?since=" + encodeURIComponent(since) + "&limit=10", "GET", this.tokenHeaders(token));
      msgs.messages = msgs.messages.map(element => new Message().deserialize(element).setURL(url));
      return msgs;
    });
  }
  /** Gotify pages strictly below since; request one and verify exact identity.
   * Never substitute the next older message if the pinned one was deleted. */
  public GetPinnedMessage(url:string,token:string,id:number) {
    return defer(async()=>{
      const before=id===Number.MAX_SAFE_INTEGER?0:id+1;
      const result=await this.send<BulkMessages>(url+"/message?since="+encodeURIComponent(before)+"&limit=1","GET",this.tokenHeaders(token));
      const raw=result.messages?.find(m=>m.id===id);
      return raw?new Message().deserialize(raw).setURL(url):null;
    });
  }
  public DeleteMessage(url: string, token: string, id: number) {
    return this.request<void>(url + "/message/" + encodeURIComponent(id), "DELETE", this.tokenHeaders(token));
  }
  public DeleteAllMessages(url: string, token: string) {
    return this.request<void>(url + "/message", "DELETE", this.tokenHeaders(token));
  }
  public GetApplications(url: string, token: string) {
    return defer(async () => {
      const apps = await this.send<Application[]>(url + "/application", "GET", this.tokenHeaders(token));
      return apps.map(element => new Application().deserialize(element).setURL(url));
    });
  }
}
