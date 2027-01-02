# Native visual verification

Use an isolated emulator (not a personal device). Build the debug APK and
start `python3 tests/fixture_server.py` locally. Run
`adb -s emulator-5556 reverse tcp:18765 tcp:18765`, then install the debug
APK on that emulator only. Open the app and enter `http://127.0.0.1:18765`;
acknowledge the HTTP warning for this local fixture, and use the synthetic
client token `fixture-client-token`. The fixture has two apps and two initial
messages. It deliberately returns a 503 for the websocket so the UI must
report periodic-check fallback; it does not simulate live notifications.

Capture actual screenshots with `adb -s emulator-5556 exec-out screencap -p`
at the login, inbox, filtered inbox, pinned-app and settings screens. Inspect
both normal and small screen widths, dark/light, enlarged text, and TalkBack
focus. Verify account isolation using a second fixture on a different local
port with overlapping message identifiers. Test real websocket and REST
pagination, interrupted recovery, deduplication, unread read/clear, process
restart, boot, permissions, and safe image loading separately. Never use a
personal Gotify URL/token or message contents in screenshots. Do not publish
a release until all parity entries are actually verified.
