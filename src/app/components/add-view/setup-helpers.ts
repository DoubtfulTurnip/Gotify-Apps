export type DeliveryMode = "live" | "poll";
export function normaliseServer(value: string): string {
  if (!value || !/^https?:\/\//i.test(value) || value.trim() !== value || /[\\\u0000-\u0020]/.test(value)) { throw new Error("Enter a valid server address."); }
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password || value.includes("?") || value.includes("#")) {
    throw new Error("Enter an HTTP or HTTPS address without credentials, a query or a fragment.");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}
export function hostPattern(server: string): string {
  const url = new URL(normaliseServer(server));
  return url.protocol + "//" + url.hostname + "/*";
}
export function serverVersion(value: unknown): number | null {
  const m = typeof value === "string" && /^v?(\d+)\./.exec(value);
  return m ? Number(m[1]) : null;
}
export function configSnippet(extensionUrl: string, major: number | null): string {
  const u = new URL(extensionUrl);
  if (u.protocol !== "moz-extension:" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(u.hostname)) { return ""; }
  const id = u.hostname.toLowerCase();
  const cors = "^moz-extension://" + id + "$";
  const stream = "^" + id + "$";
  if (major === 3) {
    return "GOTIFY_SERVER_CORS_ALLOWORIGINS=" + cors + "\nGOTIFY_SERVER_CORS_ALLOWMETHODS=GET,POST,OPTIONS,DELETE\nGOTIFY_SERVER_CORS_ALLOWHEADERS=Authorization,X-Gotify-Key,Content-Type\nGOTIFY_SERVER_STREAM_ALLOWEDORIGINS=" + stream;
  }
  if (major === 2) {
    return 'server:\n  cors:\n    alloworigins:\n      - "' + cors + '"\n    allowmethods: ["GET", "POST", "OPTIONS", "DELETE"]\n    allowheaders: ["Authorization", "X-Gotify-Key", "Content-Type"]\n  stream:\n    allowedorigins:\n      - "' + stream + '"';
  }
  return "";
}
/** Only checks if the authenticated stream opens; no synthetic messages are sent. */
export function probeStream(server: string, token: string, timeout = 5000): Promise<boolean> {
  return new Promise(resolve => {
    let ws: WebSocket;
    let timer: ReturnType<typeof setTimeout>;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) { return; }
      done = true;
      clearTimeout(timer);
      if (ws) { try { ws.close(); } catch (_) {} }
      resolve(ok);
    };
    try {
      const url = new URL(normaliseServer(server) + "/stream");
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("token", token);
      ws = new WebSocket(url.href);
      ws.onopen = () => finish(true);
      ws.onerror = ws.onclose = () => finish(false);
      timer = setTimeout(() => finish(false), timeout);
    } catch (_) { finish(false); }
  });
}
