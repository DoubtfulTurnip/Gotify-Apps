# Gotify Ext for Android (development candidate)

Native Android client based on Gotify Android 2.10.1. Independent application
ID: `io.github.doubtfulturnip.gotifyext`. Android source is MIT-licensed
([LICENSE](LICENSE)); see [provenance](UPSTREAM.md). This is not an official
Gotify release or a replacement for an installed official Gotify APK.

This is a **development candidate**, not a published signed Android release. The hosted native build and hardware-emulator smoke test have passed; remaining release gates are listed below. The browser version remains unchanged.

## Candidate changes

- Local unread IDs and per-application counts; mark all or one app read without deleting.
- Pinned applications and remembered sorting.
- Compact horizontal application filter chips; expand a message to read it.
- Opt-in remote images, isolated uncredentialed image HTTP client, and HTTP(S)-only links.
- Multiple independent server connections, separate inbox ledgers and encrypted local tokens.
- Token-first sign-in, saved profile switching, periodic missed-message reconciliation, and per-profile notification tags.
- Optional loaded-message search, unread filter, grouped sorting, priority emphasis and hidden previews.
- Private app-scoped notification broadcasts and no automatic launch of external intents.
- Separate package name, explicit HTTP confirmation, unsigned release output by default.
- Android notifications are optional: the inbox still works if denied, and its settings notice lets you enable them later. Exact-alarm permission is not required. Android battery and background restrictions may delay reconnects; the app reconciles missed messages when it can.

## Remaining release gates

See [PARITY.md](PARITY.md). Build with Android SDK 36 and JDK 21:

```sh
./gradlew --no-daemon :app:lintDebug :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease
```

Use a synthetic Gotify server and an Android emulator/device. Capture and inspect
real Android screenshots before release packaging. Do not enter real tokens or
notification content in screenshots. Do not install an unofficial signed build
over the official Gotify APK. OIDC callback is `gotifyext://oidc/callback` and
requires compatible Gotify server registration; verify before release.
