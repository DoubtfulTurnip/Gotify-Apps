"""Render the actual built UI using fictional local fixtures; no real server/credentials.
Run: python e2e/layout_regression.py <dist directory> [chromium|firefox] [executable]
Requires Python Playwright + installed browser. Exit nonzero on overflow.
"""
import json
import mimetypes
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

root = Path(sys.argv[1]).resolve()
engine = sys.argv[2] if len(sys.argv) > 2 else "chromium"
executable = sys.argv[3] if len(sys.argv) > 3 else None
SERVER = "https://gotify.example"
output = Path(os.environ.get("GOTIFY_SCREENSHOTS", "artifacts/layout"))
output.mkdir(parents=True, exist_ok=True)
messages = [{
    "id": i, "appid": 2 if i == 2 else 1, "priority": 8 if i % 3 == 0 else 4,
    "date": "2026-12-28T06:00:00Z", "title": {1:"Backup completed", 2:"A deliberately long notification heading " * 12, 3:"Camera event"}.get(i, "Example alert "+str(i)),
    "message": "All checks passed." if i != 2 else "Example notification with a long identifier " + "abcdefghij" * 40,
    "extras": {},
} for i in range(1, 13)]
messages[2]["message"] = "Safe **bold** text. [bad](javascript:alert(1)) <img src=x onerror=alert(1)> ![blocked](https://media.example/image.png)"
messages[2]["extras"] = {"client::display": {"contentType": "text/markdown"}}
messages[3]["extras"] = {"client::notification": {"bigImageUrl":"https://media.example/attachment.png"}}
storage = {"connections": [{"url": SERVER, "token": "fixture-only", "deliveryMode": "live"}],
           "deliveryStatus": {SERVER: {"state": "live", "unread": [1, 2, 3]}}, "theme": "dark"}
script = """
const stored = %s;
const get = (keys, cb) => {
  const selected = Array.isArray(keys) ? keys : [keys];
  cb(Object.fromEntries(selected.filter(k => k in stored).map(k => [k, stored[k]])));
};
Object.defineProperty(window, 'chrome', { configurable:true, value: {
  storage: {local:{get,set:()=>undefined}, onChanged:{addListener:()=>undefined}},
  runtime: {id:'fixture', onMessage:{addListener:()=>undefined}, sendMessage:(_, cb)=>cb?.({ok:true}),
    getURL:()=> 'http://fixture.test/index.html'},
  permissions:{request:(_,cb)=>cb(true), contains:(_,cb)=>cb(true)},
  windows:{create:(_,cb)=>cb?.()}, downloads:{download:(_,cb)=>cb?.()}
}});
""" % json.dumps(storage)

def route_request(route):
    parsed = urlsplit(route.request.url)
    if parsed.hostname == "fixture.test":
        rel = parsed.path.lstrip("/") or "index.html"
        target = (root / rel).resolve()
        if target.is_relative_to(root) and target.is_file():
            route.fulfill(path=target, content_type=mimetypes.guess_type(target)[0] or "application/octet-stream")
        else:
            route.fulfill(status=404, body="Not found")
    elif parsed.hostname == "gotify.example":
        headers = {"access-control-allow-origin":"*", "access-control-allow-headers":"*", "access-control-allow-methods":"GET,OPTIONS"}
        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
        elif parsed.path == "/application":
            route.fulfill(json=[{"id":1, "name":"Home automation", "image":""}, {"id":2, "name":"Example application " + "X"*70, "image":""}], headers=headers)
        elif parsed.path == "/message":
            route.fulfill(json={"messages":messages, "paging":{"since":0,"size":len(messages)}}, headers=headers)
        else:
            route.fulfill(status=404, headers=headers)
    elif parsed.hostname == "media.example":
        route.fulfill(status=200, content_type="image/svg+xml", body='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="130"><rect width="300" height="130" rx="10" fill="#405881"/><text x="20" y="68" fill="white" font-size="18">Example notification image</text></svg>')
    else:
        route.abort()

def bounds(page):
    return page.evaluate("""() => {
      const edge = document.documentElement.clientWidth;
      const sels = ['.topbar','.status-bar','.location','.status','.count','button[aria-label="Settings"]',
        'button[aria-label="Refresh notifications"]','.inbox-heading','.inbox-heading button',
        '.more-options','.options-grid select','.options-grid input','.message-actions button','.message-detail','.msg-content','.setup input','.setup select','.setup button','.mat-mdc-dialog-surface','.mat-mdc-dialog-actions button','.message-row','.message-summary','.message-right','.time','.msg-title','.preview'];
      const outside = sels.flatMap(s=>Array.from(document.querySelectorAll(s))
        .filter(e=>e.getClientRects().length && !e.closest("details:not([open]) :not(summary)"))
        .map(e=>({s,left:Math.round(e.getBoundingClientRect().left),right:Math.round(e.getBoundingClientRect().right)}))
        .filter(r=>r.left<0 || r.right>edge+1));
      return {edge, documentWidth:document.documentElement.scrollWidth, bodyWidth:document.body.scrollWidth,
        outside:outside.slice(0,10), scrolls:[...document.querySelectorAll('ng-scrollbar, .ng-scroll-content, .ng-scroll-viewport, .global-scrollbar, .mat-sidenav-content, .content, app-message-view')].map(e=>({tag:e.tagName,cls:e.className,w:e.clientWidth,sw:e.scrollWidth}))};
    }""")

failed = False
def check(page, label, screenshot=False):
    global failed
    data = bounds(page)
    width = data["edge"]
    # Inspect both document overflow and individual controls: hiding overflow is not a fix.
    bad = bool(data["outside"]) or data["documentWidth"] > width+1 or data["bodyWidth"] > width+1 or any(x["sw"] > x["w"]+1 for x in data["scrolls"])
    if "-popout" in label: bad |= data["bodyWidth"] < width-1
    print(f"{engine} {label} {'FAIL' if bad else 'PASS'} {json.dumps(data)}", flush=True)
    failed |= bad
    if screenshot:
        page.screenshot(path=output / f"{engine}-{label}.png")
    return not bad

with sync_playwright() as p:
    browser = getattr(p, engine).launch(headless=True, **({"executable_path":executable} if executable else {}))
    for width,height,pop in [(320,420,False),(400,560,False),(425,570,False),(800,520,True),(480,360,True),(1200,700,True)]:
        ctx = browser.new_context(viewport={"width":width,"height":height})
        ctx.add_init_script(script)
        ctx.route("**/*", route_request)
        page=ctx.new_page()
        image_requests=[]
        image_headers=[]
        def record_image(request):
            if urlsplit(request.url).hostname == "media.example":
                image_requests.append(request.url)
                image_headers.append(request.headers)
        page.on("request", record_image)
        page.goto("http://fixture.test/index.html" + ("?popout=1" if pop else ""))
        page.locator(".message-row").nth(1).wait_for(timeout=15000)
        page.evaluate("document.fonts.ready")
        assert page.evaluate('Array.from(document.fonts).some(f => f.family.includes("Material Icons") && f.status === "loaded")'), "Local icon font failed to load"
        page.wait_for_timeout(250)
        label=f"{width}x{height}-{'popout' if pop else 'popup'}"
        good=check(page,label,True)
        if good:
            assert page.get_by_role("button",name="Open separate window").count() == (0 if pop else 1), "Incorrect pop-out control"
        if good and width in (320,400,800):
            # Real interactive checks, using only fictional data.
            page.get_by_role("button",name="Settings",exact=True).click()
            page.get_by_text("Search and filters",exact=True).click()
            page.get_by_role("button",name="Close settings",exact=True).click()
            page.locator("mat-sidenav.mat-drawer-opened").wait_for(state="detached")
            page.wait_for_timeout(350)
            check(page,label+"-filters",True)
            page.locator(".message-summary").nth(1).click()
            page.locator(".message-detail").wait_for()
            page.get_by_text("Message actions",exact=True).click()
            check(page,label+"-expanded",True)
            page.get_by_role("button",name="Delete",exact=True).click()
            page.get_by_role("heading",name="Delete notification").wait_for()
            check(page,label+"-confirm",True)
            page.get_by_role("button",name="Cancel",exact=True).click()
            page.locator(".message-summary").nth(1).click()
            page.locator(".message-summary").nth(2).click()
            message=page.locator(".msg-content").first
            message.wait_for()
            assert message.locator("strong").inner_text()=="bold"
            assert message.locator("img,script,[onerror],[onclick],a[href^='javascript:']").count()==0
            assert "Remote image blocked" in message.inner_text()
            assert not image_requests, "Remote image fetched before consent"
            page.get_by_role("button",name="Settings",exact=True).click()
            page.get_by_text("Load images automatically",exact=True).click()
            page.wait_for_timeout(350)
            page.screenshot(path=output / f"{engine}-{label}-image-setting.png")
            page.get_by_role("button",name="Close settings",exact=True).click()
            page.locator("mat-sidenav.mat-drawer-opened").wait_for(state="detached")
            page.wait_for_timeout(350)
            page.locator(".msg-content img").wait_for()
            page.locator(".msg-content img").scroll_into_view_if_needed()
            page.wait_for_function("document.querySelector('.msg-content img').naturalWidth > 0")
            assert image_requests
            assert all("referer" not in h and "x-gotify-key" not in h for h in image_headers), "Image request leaked referrer or Gotify token header"
            assert message.locator("script,[onerror],[onclick],a[href^='javascript:']").count()==0
            check(page,label+"-automatic-image",True)
            # Reopening the same UI retains the device-local preference.
            assert page.evaluate("JSON.parse(localStorage.getItem('gotify-display-options')).autoImages") is True
            before_reload=len(image_requests)
            page.reload()
            page.locator(".message-row").nth(2).wait_for()
            assert page.get_by_role("button",name="Open separate window").count() == (0 if pop else 1), "Detached mode lost across reload"
            assert page.locator(".msg-content img").count()==0
            assert len(image_requests)==before_reload, "Collapsed messages must not fetch images"
            page.locator(".message-summary").nth(2).click()
            page.locator(".msg-content img").wait_for()
            page.locator(".message-summary").nth(2).click()
            page.locator(".message-summary").nth(3).click()
            page.locator(".big-image").wait_for()
            page.locator(".big-image").scroll_into_view_if_needed()
            page.wait_for_function("document.querySelector('.big-image').naturalWidth > 0")
            assert any("/attachment.png" in url for url in image_requests)
            page.locator(".message-summary").nth(3).click()
            page.locator(".message-summary").nth(2).click()
            page.get_by_role("button",name="Settings",exact=True).click()
            page.get_by_text("Load images automatically",exact=True).click()
            page.get_by_role("button",name="Close settings",exact=True).click()
            page.locator("mat-sidenav.mat-drawer-opened").wait_for(state="detached")
            page.wait_for_timeout(350)
            assert message.locator("img").count()==0
            page.locator(".message-summary").nth(2).click()
            assert page.locator(".message-row").count()==len(messages), "Cancelling should preserve messages"
            page.get_by_role("searchbox",name="Search loaded messages").fill("not-a-real-message-12345")
            page.get_by_role("heading",name="No matching messages").wait_for()
            page.get_by_role("button",name="Reset filters").click()
            # Angular schedules the DOM update after the click. Wait for the
            # exact expected condition rather than reading the old tree.
            expect(page.get_by_role("searchbox",name="Search loaded messages")).to_have_value("")
            expect(page.locator(".message-row")).to_have_count(len(messages))
            page.get_by_role("button",name="Settings",exact=True).click()
            page.get_by_role("heading",name="Settings",exact=True).wait_for()
            page.wait_for_timeout(300)
            assert page.locator(".application-name").evaluate_all("(elements) => elements.every(e => e.scrollWidth <= e.clientWidth + 1)"), "Application name overflows drawer"
            assert page.get_by_role("button",name="Close settings",exact=True).is_visible()
            page.screenshot(path=output / f"{engine}-{label}-settings.png")
            page.get_by_role("button",name="Light mode",exact=False).click()
            page.get_by_role("button",name="Close settings",exact=True).click()
            page.wait_for_timeout(300)
            page.locator(".global-scrollbar").evaluate("(e) => {e.scrollTop=0}")
            check(page,label+"-light",True)
            if pop:
                page.set_viewport_size({"width":330,"height":320})
                page.wait_for_timeout(300)
                check(page,label+"-resized",True)
            # Check the existing settings navigation into setup.
            page.get_by_role("button",name="Servers",exact=True).click()
            page.get_by_text("Add server",exact=True).first.click()
            page.locator("#server-url").wait_for()
            page.locator("mat-sidenav.mat-drawer-opened").wait_for(state="detached")
            page.wait_for_timeout(400)
            page.locator(".global-scrollbar").evaluate("(e) => {e.scrollTop=0}")
            check(page,label+"-setup",True)
        ctx.close()
    browser.close()
sys.exit(1 if failed else 0)
