#!/usr/bin/env python3
"""Run actual UI smoke against a disposable emulator only. No user tokens/data."""
import argparse
import re
import subprocess
import time
from urllib.request import Request, urlopen
from pathlib import Path
from xml.etree import ElementTree as ET

parser = argparse.ArgumentParser()
parser.add_argument("--serial", required=True)
parser.add_argument("--apk", required=True)
parser.add_argument("--screens", required=True)
args = parser.parse_args()
if not re.fullmatch(r"emulator-[0-9]+", args.serial):
    raise SystemExit("Refusing to run against a non-emulator serial.")
adb = ["adb", "-s", args.serial]
package = "io.github.doubtfulturnip.gotifyext"
screens = Path(args.screens)
screens.mkdir(parents=True, exist_ok=True)

def run(*command, **kwargs):
    return subprocess.run(adb + list(command), check=True, capture_output=True, timeout=45, **kwargs)

def shell(*command):
    return run("shell", *command, text=True).stdout

def tree():
    shell("uiautomator", "dump", "/sdcard/gotify-ext-smoke.xml")
    return ET.fromstring(shell("cat", "/sdcard/gotify-ext-smoke.xml"))

def find(resource_id=None, text=None, desc=None, timeout=35):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            for node in tree().iter("node"):
                if resource_id and node.attrib.get("resource-id") == f"{package}:id/{resource_id}":
                    return node
                if desc and node.attrib.get("content-desc", "").casefold() == desc.casefold():
                    return node
                if text and node.attrib.get("text", "").replace(chr(8217), chr(39)).casefold() == text.replace(chr(8217), chr(39)).casefold():
                    return node
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    raise AssertionError(f"UI element absent: {resource_id or text or desc}")

def tap(node):
    bounds = list(map(int, re.findall(r"\d+", node.attrib["bounds"])))
    shell("input", "tap", str((bounds[0] + bounds[2]) // 2), str((bounds[1] + bounds[3]) // 2))

def screenshot(name):
    png = run("exec-out", "screencap", "-p").stdout
    if not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AssertionError("Invalid screenshot")
    (screens / f"{name}.png").write_bytes(png)

if shell("getprop", "ro.kernel.qemu").strip() != "1":
    raise SystemExit("Refusing to run against a possible physical device.")
if shell("getprop", "sys.boot_completed").strip() != "1":
    raise SystemExit("Emulator has not booted.")
try:
    run("install", "-r", args.apk)
    # No personal emulator data: ensure the installed test package is isolated.
    shell("pm", "clear", package)
    run("reverse", "tcp:18765", "tcp:18765")
    run("reverse", "tcp:18766", "tcp:18766")
    shell("am", "start", "-n", f"{package}/com.github.gotify.init.InitializationActivity")
    find(resource_id="gotify_url_editext")
    screenshot("01-login")
    tap(find(resource_id="gotify_url_editext"))
    shell("input", "text", "http://127.0.0.1:18765")
    tap(find(resource_id="checkurl"))
    # The synthetic fixture uses loopback-only HTTP deliberately.
    tap(find(text="I UNDERSTAND"))
    tap(find(resource_id="token_login"))
    tap(find(text="Client token"))
    shell("input", "text", "fixture-client-token")
    tap(find(text="CONNECT"))
    sdk = int(shell("getprop", "ro.build.version.sdk").strip())
    if sdk >= 33:
        # Denying actual Android permission must leave the inbox usable.
        tap(find(text="Don't allow", timeout=45))
        find(text="Backup complete", timeout=60)
        note = find(resource_id="notification_permission_note")
        screenshot("02a-notifications-denied")
        tap(note)
        assert any(n.attrib.get("package") == "com.android.settings" for n in tree().iter("node"))
        # Grant only the disposable test package for later notification taps.
        shell("pm", "grant", package, "android.permission.POST_NOTIFICATIONS")
        shell("input", "keyevent", "4")
        find(text="Backup complete", timeout=60)
        assert not any(n.attrib.get("resource-id") == f"{package}:id/notification_permission_note" for n in tree().iter("node"))

    find(text="Backup complete", timeout=60)
    find(text="Read the fixture report.")
    screenshot("02-inbox")
    tap(find(text="Backup complete"))
    find(text="Read the fixture report.")
    screenshot("03-expanded-message")
    # The fixture intentionally refuses live stream connection with 503.
    # Connection status may cycle between periodic checks and reconnecting.
    status = find(resource_id="connection_status").attrib.get("text")
    assert status in ("Periodic checks", "Reconnecting", "Connecting"), f"Unexpected status: {status}"
    find(resource_id="app_filters")
    find(text="All (0)")
    # Inject two synthetic messages only after baseline/authentication; REST fallback
    # must collect each exactly once without a working websocket.
    with urlopen(Request("http://127.0.0.1:18765/test/seed", method="POST",
                         headers={"X-Gotify-Key": "fixture-client-token"}), timeout=5) as reply:
        assert reply.status == 200
    find(text="All (2)", timeout=100)
    tap(find(text="Backups (1)"))
    find(text="Fresh backup notice")
    assert not any(n.attrib.get("text") == "Fresh health notice" for n in tree().iter("node"))
    screenshot("04-filtered-app")
    tap(find(desc="More options"))
    tap(find(text="Mark app read"))
    find(text="All (1)")
    tap(find(desc="More options"))
    tap(find(text="Pin app"))
    find(text="★ Backups (0)")
    tap(find(text="All (1)"))
    find(text="★ Backups (0)")
    screenshot("05-pinned-app")
    print("PASS: native token setup, clean Markdown, periodic REST recovery, exact unread counts, app filtering, mark-read and pinning.")
    # Configure an independent server with the same application and message IDs.
    def seed(port, route, token):
        with urlopen(Request(f"http://127.0.0.1:{port}/test/{route}", method="POST",
                             headers={"X-Gotify-Key": token}), timeout=5) as reply:
            assert reply.status == 200

    seed(18765, "enable", "fixture-client-token")
    tap(find(desc="More options"))
    tap(find(text="Servers"))
    tap(find(text="Add server…"))
    find(resource_id="gotify_url_editext")
    tap(find(resource_id="gotify_url_editext"))
    shell("input", "text", "http://127.0.0.1:18766")
    tap(find(resource_id="checkurl"))
    tap(find(text="I UNDERSTAND"))
    tap(find(resource_id="token_login"))
    tap(find(text="Client token"))
    shell("input", "text", "second-fixture-token")
    tap(find(text="CONNECT"))
    find(text="Second Backup complete", timeout=60)
    find(text="Live", timeout=60)
    find(text="All (0)")
    assert not any(n.attrib.get("text") == "Fresh health notice" for n in tree().iter("node"))
    screenshot("06-second-server")
    # Equal numeric message IDs, duplicate frames and inactive-profile delivery.
    seed(18765, "live", "fixture-client-token")
    seed(18766, "live", "second-fixture-token")
    find(text="Second live notification", timeout=20)
    find(text="All (1)", timeout=20)
    assert not any(n.attrib.get("text") == "First live notification" for n in tree().iter("node"))
    screenshot("07-second-live")
    tap(find(desc="More options"))
    tap(find(text="Servers"))
    find(text="http://127.0.0.1:18765 (2)", timeout=20)
    find(text="http://127.0.0.1:18766 (1)", timeout=20)
    screenshot("08-isolated-counts")
    shell("input", "keyevent", "4")
    shell("cmd", "statusbar", "expand-notifications")
    screenshot("09-shade")
    tap(find(text="First live notification", timeout=30))
    time.sleep(2)
    screenshot("09a-notification-tap")
    print(shell("logcat", "-d", "-s", "GotifyProfileRoute:I", "*:S"))
    registry = ET.fromstring(shell("run-as", package, "cat", "shared_prefs/gotify-profiles.xml"))
    active = next((n.text for n in registry if n.attrib.get("name") == "active"), None)
    assert active == "primary", "Notification tap did not select primary profile"
    find(text="First live notification", timeout=45)
    find(text="All (2)", timeout=20)
    assert not any(n.attrib.get("text") == "Second live notification" for n in tree().iter("node"))
    screenshot("09-notification-switch")
    # Terminate only the test package and relaunch: persist counts, pins and profile.
    shell("am", "force-stop", package)
    shell("am", "start", "-n", f"{package}/com.github.gotify.init.InitializationActivity")
    find(text="First live notification", timeout=45)
    find(text="All (2)")
    find(text="Live", timeout=45)
    find(text="? Backups (1)")
    screenshot("10-restart")
    print("PASS: two real WebSocket streams, overlapping IDs and duplicate frame isolation, notification profile tap and process restart.")
    # Optional presentation settings are off until chosen.
    assert not any(n.attrib.get("resource-id") == f"{package}:id/group_heading" for n in tree().iter("node"))
    tap(find(text="First live notification"))
    assert not any(n.attrib.get("resource-id") == f"{package}:id/message_copy" for n in tree().iter("node"))
    tap(find(text="First live notification"))
    tap(find(desc="Open navigation drawer"))
    tap(find(text="Settings"))

    def scroll_to(text):
        for attempt in range(5):
            try:
                return find(text=text, timeout=4)
            except AssertionError:
                shell("input", "swipe", "150", "520", "150", "220", "350")
        return find(text=text)

    tap(scroll_to("Group loaded messages by app"))
    tap(scroll_to("Show quick message actions"))
    shell("input", "keyevent", "4")
    find(text="Backups")
    tap(find(text="First live notification"))
    find(text="Copy message")
    screenshot("11-optional-actions")
    tap(find(text="Copy message"))
    tap(find(desc="Delete message"))
    tap(find(text="CANCEL"))
    find(text="First live notification")
    tap(find(desc="More options"))
    tap(find(text="Mark all read"))
    find(text="All (0)")
    screenshot("12-mark-all-read")
    print("PASS: opt-in group labels and copy actions, cancel destructive action, mark all read.")


except Exception:
    try:
        screenshot("99-failure")
    except Exception:
        pass
    raise
finally:
    run("reverse", "--remove", "tcp:18765")
    run("reverse", "--remove", "tcp:18766")
