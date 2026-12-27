import {firstValueFrom} from "rxjs";
import {GotifyAPIService} from "./gotify-api.service";

describe("GotifyAPIService", () => {
  let service: GotifyAPIService;
  beforeEach(() => { service = new GotifyAPIService(); });
  it("authenticates REST without logging a token in the URL or following redirects", async () => {
    const request = spyOn(window, "fetch").and.resolveTo(new Response(JSON.stringify({messages: []}), {status: 200}));
    await firstValueFrom(service.TestMessages("https://gotify.example", "synthetic-token"));
    const [url, init] = request.calls.mostRecent().args;
    expect(url).toBe("https://gotify.example/message?limit=1");
    expect(init.headers).toEqual({"X-Gotify-Key": "synthetic-token"});
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
  });
  it("does not transmit the legacy username and password to another origin", async () => {
    const request = spyOn(window, "fetch").and.resolveTo(new Response(JSON.stringify({token: "fake"}), {status: 200}));
    await firstValueFrom(service.GetClientToken("https://gotify.example", "user", "password", "Extension"));
    const [url, init] = request.calls.mostRecent().args;
    expect(url).toBe("https://gotify.example/client");
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    expect(init.headers["Authorization"]).toBe("Basic " + btoa("user:password"));
    expect(init.body).toBe(JSON.stringify({name: "Extension"}));
  });
  it("rejects denied authentication with a scrubbed error", async () => {
    spyOn(window, "fetch").and.resolveTo(new Response("sensitive response", {status: 401}));
    await expectAsync(firstValueFrom(service.TestMessages("https://gotify.example", "synthetic-token"))).toBeRejectedWithError("The server returned HTTP 401.");
  });
});