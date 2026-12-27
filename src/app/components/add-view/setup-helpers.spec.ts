import {normaliseServer, hostPattern, configSnippet, serverVersion} from "./setup-helpers";
describe("secure setup helpers", () => {
  it("keeps ports and subpaths, and requests only that host and scheme", () => {
    expect(normaliseServer("https://gotify.example:8443/base/")).toBe("https://gotify.example:8443/base");
    expect(hostPattern("https://gotify.example:8443/base")).toBe("https://gotify.example/*");
  });
  it("rejects userinfo, fragments, queries, backslashes and non-web schemes", () => {
    ["https://user:pass@gotify.example", "https://gotify.example/?x=1", "https://gotify.example/#", "https://gotify.example\\evil", "javascript:alert(1)"].forEach(url => expect(() => normaliseServer(url)).toThrow());
  });
  it("produces exact, version-specific UUID entries without wildcard scope", () => {
    const origin = "moz-extension://12345678-abcd-4321-9876-123456789abc/index.html";
    expect(configSnippet(origin, 2)).toContain('alloworigins:\n      - "^moz-extension://12345678-abcd-4321-9876-123456789abc$"');
    expect(configSnippet(origin, 3)).toContain("GOTIFY_SERVER_STREAM_ALLOWEDORIGINS=^12345678-abcd-4321-9876-123456789abc$");
    expect(configSnippet("https://gotify.example", 3)).toBe("");
    expect(configSnippet(origin, null)).toBe("");
    expect(serverVersion("v3.1.2")).toBe(3);
  });
});
