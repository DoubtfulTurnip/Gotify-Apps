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

def run(*command, timeout=45, **kwargs):
    return subprocess.run(adb + list(command), check=True, capture_output=True, timeout=timeout, **kwargs)

def shell(*command):
    return run("shell", *command, text=True).stdout

def tree():
    # A failed dump can return a zero exit status. Never read a stale UI tree.
    path = "/sdcard/gotify-ext-smoke.xml"
    shell("rm", "-f", path)
    run("shell", "uiautomator", "dump", path, timeout=20)
    return ET.fromstring(shell("cat", path))
def find(resource_id=None, text=None, desc=None, timeout=35):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            for node in tree().iter("node"):
                if resource_id and (node.attrib.get("resource-id") == f"{package}:id/{resource_id}" or (resource_id.startswith("system:") and node.attrib.get("resource-id", "").endswith("/" + resource_id.removeprefix("system:")))):
                    return node
                if desc and node.attrib.get("content-desc", "").casefold() == desc.casefold():
                    return node
                if text and node.attrib.get("text", "").replace(chr(8217), chr(39)).strip().casefold() == text.replace(chr(8217), chr(39)).strip().casefold():
                    return node
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    raise AssertionError(f"UI element absent: {resource_id or text or desc}")

def tap(node):
    match = re.fullmatch(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", node.attrib["bounds"])
    assert match, "Invalid accessibility bounds"
    left, top, right, bottom = map(int, match.groups())
    assert right > left and bottom > top, "Empty accessibility bounds"
    shell("input", "tap", str((left + right) // 2), str((top + bottom) // 2))
    time.sleep(.3)


def tap_system_notification(title):
    # Android automatically collapses multiple notifications from this package
    # into a summary. Clicking that summary opens the current app, not the
    # per-message PendingIntent. Expand it and tap the actual child notification.
    deadline = time.monotonic() + 50
    expanded = False
    time.sleep(2)
    while time.monotonic() < deadline:
        try:
            root = tree()
            parents = {child: parent for parent in root.iter() for child in parent}
            matching = next((n for n in root.iter("node")
                             if n.attrib.get("package") == "com.android.systemui" and
                             n.attrib.get("text") == title), None)
            if matching is not None:
                node = matching
                while node in parents and node.attrib.get("clickable") != "true":
                    node = parents[node]
                assert node.attrib.get("clickable") == "true", "Notification row not clickable"
                titles = {n.attrib.get("text", "") for n in node.iter("node")}
                if "Second live notification" in titles or "Fresh health notice" in titles:
                    assert not expanded, "System notification group did not expand"
                    screenshot("09-grouped-shade")
                    expand = next((n for n in node.iter("node")
                                   if "expand_button" in n.attrib.get("resource-id", "") or
                                   n.attrib.get("content-desc", "").casefold().startswith("expand")), None)
                    if expand is not None:
                        tap(expand)
                    else:
                        # The observed Android 30 collapsed group has a chevron
                        # at its top-right. Bound the tap to this actual group.
                        bounds = list(map(int, re.findall(r"-?\d+", node.attrib["bounds"])))
                        shell("input", "tap", str(bounds[2] - 27), str(bounds[1] + 27))
                    expanded = True
                    time.sleep(2)
                    continue
                screenshot("09-individual-notification")
                print("Synthetic individual notification bounds:", node.attrib.get("resource-id"), node.attrib.get("bounds"))
                tap(node)
                return
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    raise AssertionError("Actual individual system notification card absent")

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
        # Wait for the actual system overlay to finish its transition. The
        # accessibility tree may expose the permission button before rendering.
        find(resource_id="system:permission_deny_button", timeout=35)
        time.sleep(3)
        deny = find(resource_id="system:permission_deny_button", timeout=20)
        screenshot("02-permission-prompt")
        print("Synthetic denial button bounds:", deny.attrib.get("resource-id"), deny.attrib.get("bounds"))
        tap(deny)
        time.sleep(2)
        # Retry only if this same real system permission button still exists.
        try:
            deny = find(resource_id="system:permission_deny_button", timeout=5)
        except AssertionError:
            pass
        else:
            screenshot("02-permission-still-open")
            tap(deny)
            time.sleep(2)
        find(text="Backup complete", timeout=60)
        note = find(resource_id="notification_permission_note")
        screenshot("02a-notifications-denied")
        tap(note)
        time.sleep(2)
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
    tap_system_notification("First live notification")
    time.sleep(2)
    screenshot("09a-notification-tap")
    print(shell("logcat", "-d", "-s", "GotifyProfileRoute:I", "*:S"))
    print("Activity routes:", [line for line in shell("logcat", "-d", "-s", "ActivityTaskManager:I", "*:S").splitlines() if package in line][-8:])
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
    find(text="\u2605 Backups (1)")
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

    # Background the test app, deliberately drop both established websocket
    # connections, add two REST-only messages per server, and reconnect.
    # This exercises real idle/background session recovery, not Android Doze.
    shell("input", "keyevent", "3")
    for port, token in ((18765, "fixture-client-token"), (18766, "second-fixture-token")):
        seed(port, "pause", token)
    time.sleep(4)
    for port, token in ((18765, "fixture-client-token"), (18766, "second-fixture-token")):
        seed(port, "idle", token)
        seed(port, "enable", token)
    shell("am", "start", "-n", f"{package}/com.github.gotify.init.InitializationActivity")
    find(text="All (2)", timeout=100)
    find(text="Live", timeout=60)
    find(text="First idle backup", timeout=45)
    assert not any(n.attrib.get("text", "").startswith("Second idle") for n in tree().iter("node"))
    screenshot("13-idle-recovery")
    tap(find(desc="More options"))
    tap(find(text="Servers"))
    find(text="http://127.0.0.1:18765 (2)", timeout=30)
    find(text="http://127.0.0.1:18766 (3)", timeout=100)
    screenshot("14-idle-isolated-counts")
    print("PASS: backgrounded app, two dropped streams, REST-only messages across both apps and servers, reconnect and isolated counts.")


except Exception:
    try:
        screenshot("99-failure")
    except Exception:
        pass
    raise
finally:
    run("reverse", "--remove", "tcp:18765")
    run("reverse", "--remove", "tcp:18766")
