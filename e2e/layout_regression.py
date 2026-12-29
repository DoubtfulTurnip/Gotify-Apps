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
        'button[aria-label="Refresh notifications"]','.inbox-heading','.inbox-heading button','.app-filter-bar','.app-filter','.inbox-tools','.inbox-tools button','.sort-control select','.pin-button',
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
    for width,height,pop in ([] if os.environ.get("GOTIFY_UNREAD_ONLY") else [(320,420,False),(400,560,False),(425,570,False),(800,520,True),(480,360,True),(1200,700,True)]):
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
    # Full durable unread snapshot, far larger than the initial ten rows.
    # Mock only the WebExtension API contract here; manager unit tests exercise
    # real persistence/reconciliation and concurrent arrivals independently.
    many = [{"id":i,"appid":(i-1)%6+1,"title":f"Alert {i}","message":"Synthetic notification","date":"2026-12-29T07:00:00Z","priority":4,"extras":{}} for i in range(64,0,-1)]
    initial = {"connections":[{"url":SERVER,"token":"fixture-only","deliveryMode":"live"}],
        "deliveryStatus":{SERVER:{"state":"live","unread":list(range(1,65)),"unreadApps":{str(m["id"]):m["appid"] for m in many}}},"theme":"dark"}
    mock = """const initial = %s;
const stored = JSON.parse(localStorage.getItem('fixture-read-state') || JSON.stringify(initial));
const listeners = [];
window.testReadBatches = [];
window.failRead = false;
window.failPin=false;
Object.defineProperty(window,'chrome',{configurable:true,value:{
 storage:{local:{get:(keys,cb)=>cb(Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>k in stored).map(k=>[k,stored[k]]))),set:()=>{}},onChanged:{addListener:fn=>listeners.push(fn)}},
 runtime:{id:'fixture',onMessage:{addListener:()=>{}},sendMessage:(r,cb)=>{
   if (r.kind==='gotify-pin-set') {
     if(window.failPin){cb({ok:false});return;}
     const pins=(stored.pinnedNotificationsV1||[]).filter(p=>p.url!==r.url||p.id!==r.id);
     if(r.pinned)pins.push({url:r.url,id:r.id});
     stored.pinnedNotificationsV1=pins;
     localStorage.setItem('fixture-read-state',JSON.stringify(stored));
     for(const fn of listeners)fn({pinnedNotificationsV1:{newValue:structuredClone(pins)}},'local');
   }
   if (r.kind==='gotify-read-many') {
     window.testReadBatches.push(r.groups);
     if(window.failRead){cb({ok:false});return;}
     for(const g of r.groups){const s=stored.deliveryStatus[g.url];s.unread=s.unread.filter(id=>!g.ids.includes(id));for(const id of g.ids)delete s.unreadApps[id];}
     localStorage.setItem('fixture-read-state',JSON.stringify(stored));
     for(const fn of listeners) fn({deliveryStatus:{newValue:structuredClone(stored.deliveryStatus)}},'local');
   } cb?.({ok:true});
 },getURL:()=> 'http://fixture.test/index.html'},
 permissions:{request:(_,cb)=>cb(true),contains:(_,cb)=>cb(true)},windows:{create:(_,cb)=>cb?.()},downloads:{download:(_,cb)=>cb?.()}
}});
""" % json.dumps(initial)
    app_names=["Backups","Cameras","Downloads","Home","Security","System"]
    def many_route(route):
        parsed=urlsplit(route.request.url)
        if parsed.hostname!="gotify.example": return route_request(route)
        headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"GET,OPTIONS"}
        if route.request.method=="OPTIONS": return route.fulfill(status=204,headers=headers)
        if parsed.path=="/application":
            return route.fulfill(json=[{"id":i+1,"name":name,"image":f"/icon/{i+1}"} for i,name in enumerate(app_names)],headers=headers)
        if parsed.path.startswith("/icon/"):
            idx=int(parsed.path.split("/")[-1])-1
            colours=["#4a6baf","#0e8a83","#b65e35","#8053ad","#a84157","#497b44"]
            shapes=["M8 11h16v14H8z M11 7h10v4H11z","M7 10h18v13H7z M13 16a4 4 0 1 0 8 0a4 4 0 1 0 -8 0","M16 6v14m-6-6 6 6 6-6M8 25h16","M6 15 16 7l10 8v10H6z","M16 5 25 9v7q0 7-9 11-9-4-9-11V9z","M7 7h18v18H7z M11 12h10M11 16h10M11 20h10"]
            svg=f'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="{colours[idx]}"/><path d="{shapes[idx]}" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            return route.fulfill(status=200,content_type="image/svg+xml",body=svg,headers=headers)
        if parsed.path=="/message" or parsed.path.startswith("/application/") and parsed.path.endswith("/message"):
            from urllib.parse import parse_qs
            before=int(parse_qs(parsed.query).get("since",["999999"])[0])
            app_id=int(parsed.path.split("/")[2]) if parsed.path!="/message" else None
            matching=[m for m in many if m["id"]<before and (app_id is None or m["appid"]==app_id)]
            limit=int(parse_qs(parsed.query).get("limit",["10"])[0]);chunk=matching[:limit];next_id=chunk[-1]["id"] if len(matching)>limit else 0
            return route.fulfill(json={"messages":chunk,"paging":{"since":next_id,"size":len(chunk)}},headers=headers)
        return route.fulfill(status=404,headers=headers)
    for width,height,pop in [(320,420,False),(400,560,False),(800,520,True)]:
        ctx=browser.new_context(viewport={"width":width,"height":height});ctx.add_init_script(mock);ctx.route("**/*",many_route)
        page=ctx.new_page();page.on("pageerror",lambda err: print("Fixture error:",str(err),flush=True));page.goto("http://fixture.test/index.html"+("?popout=1" if pop else ""))
        expect(page.locator(".message-row")).to_have_count(10)
        expect(page.get_by_role("button",name="All applications, 64 unread")).to_have_attribute("aria-pressed","true")
        label=f"{width}x{height}-{'popout' if pop else 'popup'}-unread-apps"
        check(page,label,True)
        if width<800:
            page.get_by_role("button",name="Show 3 more applications").click()
        expect(page.get_by_role("button",name="Security, 10 unread")).to_be_visible()
        check(page,label+"-expanded",True)
        page.get_by_role("button",name="Security, 10 unread").click()
        expect(page.get_by_role("heading",name="Security")).to_be_visible()
        # Real per-app history includes messages outside the initial page.
        expect(page.locator(".message-row")).to_have_count(10)
        expect(page.locator(".message-row .meta-line > span:first-child")).to_have_text(["Security"]*10)
        check(page,label+"-selected",True)
        if width==400:
            old_row=page.locator(".message-row").filter(has=page.get_by_text("Alert 5",exact=True))
            page.evaluate("window.failPin=true")
            old_row.get_by_role("button",name="Pin notification",exact=True).click()
            expect(page.get_by_role("button",name="Back to top",exact=True)).to_be_visible()
            expect(page.get_by_role("button",name="Pinned notifications, 0")).to_be_visible()
            expect(page.get_by_role("alert")).to_have_text("Could not save pin. Try again.")
            page.evaluate("window.failPin=false")
            old_row.get_by_role("button",name="Pin notification",exact=True).click()
            expect(old_row.get_by_role("button",name="Unpin notification",exact=True)).to_have_attribute("aria-pressed","true")
            expect(page.get_by_role("button",name="Pinned notifications, 1")).to_be_visible()
            expect(page.get_by_role("button",name="All applications, 64 unread")).to_be_visible()
            page.get_by_role("button",name="Back to top",exact=True).click()
        page.get_by_role("button",name="Mark all Security notifications as read").click()
        expect(page.get_by_role("button",name="All applications, 54 unread")).to_be_visible()
        expect(page.get_by_role("button",name="Security, 0 unread")).to_have_attribute("aria-pressed","true")
        assert len(page.evaluate("window.testReadBatches[0][0].ids"))==10
        page.get_by_role("button",name="All applications, 54 unread").click()
        page.evaluate("window.failRead=true")
        page.get_by_role("button",name="Mark all notifications as read").click()
        expect(page.get_by_role("button",name="All applications, 54 unread")).to_be_visible()
        page.evaluate("window.failRead=false")
        page.get_by_role("button",name="Mark all notifications as read").click()
        expect(page.get_by_role("button",name="All applications, 0 unread")).to_be_visible()
        assert len(page.evaluate("window.testReadBatches.at(-1)[0].ids"))==54
        assert page.locator(".message-row").count()>=10
        check(page,label+"-cleared",True)
        if width==400:
            page.get_by_role("combobox",name="Sort notifications").select_option("oldest")
            expect(page.get_by_role("combobox",name="Sort notifications")).to_have_value("oldest")
        page.reload()
        expect(page.get_by_role("button",name="All applications, 0 unread")).to_have_attribute("aria-pressed","true")
        expect(page.locator(".message-row")).to_have_count(10)
        if width==400:
            expect(page.get_by_role("combobox",name="Sort notifications")).to_have_value("oldest")
            detached=ctx.new_page();detached.goto("http://fixture.test/index.html?popout=1")
            expect(detached.get_by_role("combobox",name="Sort notifications")).to_have_value("oldest")
            detached.get_by_role("combobox",name="Sort notifications").select_option("priority")
            expect(page.get_by_role("combobox",name="Sort notifications")).to_have_value("priority")
            detached.close()
            expect(page.get_by_role("button",name="Pinned notifications, 1")).to_be_visible()
            page.get_by_role("button",name="Pinned notifications, 1").click()
            expect(page.locator(".message-row")).to_have_count(1)
            expect(page.get_by_text("Alert 5",exact=True)).to_be_visible()
            # Pin is retrieved from the server beyond the initial ten rows.
            check(page,label+"-pinned",True)
            page.get_by_role("button",name="Back to inbox",exact=True).click()
            # Deleted pinned message must never resolve to the next older ID.
            removed=next(m for m in many if m["id"]==5)
            many.remove(removed)
            page.get_by_role("button",name="Pinned notifications, 1").click()
            expect(page.get_by_text("Notification no longer available")).to_be_visible()
            expect(page.locator(".message-row")).to_have_count(0)
            page.get_by_role("button",name="Unpin",exact=True).click()
            expect(page.get_by_role("heading",name="No pinned notifications")).to_be_visible()
            many.append(removed);many.sort(key=lambda m:m["id"],reverse=True)
            page.get_by_role("button",name="Back to inbox",exact=True).click()
            expect(page.get_by_role("button",name="Pinned notifications, 0")).to_be_visible()
            page.get_by_role("button",name="Settings",exact=True).click()
            page.get_by_role("button",name="Light mode",exact=False).click()
            page.get_by_role("button",name="Close settings",exact=True).click()
            page.wait_for_timeout(300)
            check(page,label+"-cleared-light",True)
        ctx.close()
    browser.close()
sys.exit(1 if failed else 0)
