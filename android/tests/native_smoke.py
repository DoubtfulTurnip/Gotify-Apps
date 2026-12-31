#!/usr/bin/env python3
"""Run actual UI smoke against a disposable emulator only. No user tokens/data."""
import argparse
import re
import subprocess
import time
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

def find(resource_id=None, text=None, timeout=35):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            for node in tree().iter("node"):
                if resource_id and node.attrib.get("resource-id") == f"{package}:id/{resource_id}":
                    return node
                if text and node.attrib.get("text", "").casefold() == text.casefold():
                    return node
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    raise AssertionError(f"UI element absent: {resource_id or text}")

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
    shell("am", "start", "-n", f"{package}/com.github.gotify.init.InitializationActivity")
    tap(find(resource_id="gotify_url_editext"))
    screenshot("01-login")
    shell("input", "text", "http://127.0.0.1:18765")
    tap(find(resource_id="checkurl"))
    # The synthetic fixture uses loopback-only HTTP deliberately.
    tap(find(text="I UNDERSTAND"))
    tap(find(resource_id="token_login"))
    tap(find(text="Client token"))
    shell("input", "text", "fixture-client-token")
    tap(find(text="CONNECT"))
    find(text="Backup complete", timeout=60)
    screenshot("02-inbox")
    tap(find(text="Backup complete"))
    find(text="Read the fixture report.")
    screenshot("03-expanded-message")
    # The fixture intentionally refuses live stream connection with 503.
    # Connection status may cycle between periodic checks and reconnecting.
    status = find(resource_id="connection_status").attrib.get("text")
    assert status in ("Periodic checks", "Reconnecting", "Connecting"), f"Unexpected status: {status}"
    find(resource_id="app_filters")
    print("PASS: native token setup, fixture inbox, and expanded Markdown message.")
finally:
    run("reverse", "--remove", "tcp:18765")
