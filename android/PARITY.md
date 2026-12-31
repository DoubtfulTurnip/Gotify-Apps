# Cross-platform feature contract

Browser releases use `v*`; Android releases use `android-v*` and separate
immutable APK assets. Update this contract and both platforms whenever shared
behaviour changes. Browser-specific CORS, optional host permissions, and pop-out
window do not apply to a native app. Android-specific notification permissions,
battery restrictions, foreground service and notification channels remain native.

| Capability | Native candidate | Release evidence required |
|---|---|---|
| All/app unread count, mark read without delete | Local IDs integrated | Device test with unloaded backlog, simultaneous receive, process restart, deletion reconciliation |
| Pin apps, remember sort | Implemented in app preferences | Device test after app restart; zero-unread pin |
| Application icon bar | App icons and counts in horizontal filter chips; drawer retained | Inspect narrow and large screens |
| Expand and mark read | Implemented via title tap | Device test for TalkBack and click/selection |
| Markdown, hyperlinks and images | Native Markwon, per-message images and optional auto-load | Verify link schemes, remote image privacy, code/links and notification payloads |
| Reconnect and catch-up | Per-profile REST floor, live dedup ledger, bounded resumable scan and periodic reconciliation | Test disconnect, reconnect, failed/paginated recovery, duplicate/race, periodic reconciliation |
| Multiple servers | Per-profile encrypted token/certificate settings, REST cursor, foreground session and tagged notifications | Exercise two servers with overlapping IDs; restart, network failover and notification tap isolation |
| Client-token setup | Token-first validation plus existing user/password and OIDC options | Verify correct credentials, failure states, HTTP acknowledgement, OIDC server compatibility and foreground fallback |
| Optional search, filters, grouping, priority, quick actions, hidden previews | Opt-in loaded-message search and unread filter, grouping, priority emphasis, hidden previews | Verify each option off by default; add richer quick actions and grouping headings |
| Stable foreground notifications | Independent foreground websocket sessions per configured profile | Android notification permission, battery, process restart, boot, pending intent isolation |
| Signed release | Separate packaging identity and inactive signing template | Native CI + screenshots, privacy scan, dedicated approved key, signature/manifest/hash inspection |

## Verified native device evidence

Hosted hardware-emulator run [52881433560](https://github.com/DoubtfulTurnip/Gotify-Apps/actions/runs/52881433560) passed real token login, clean Markdown, fallback REST catch-up, exact unread counts, application filter and mark-app-read, and pinning an app with zero unread. Five real synthetic screenshots were visually reviewed; representative captures are in [docs/images](docs/images). Other table items remain release gates.

## Build and release constraints

No signing secret is required for CI. Never reuse an existing app key or the
official Gotify package ID. Use the dedicated signing workflow only after the
native build and visual verification pass and the owner approves creating the
new signing key. The signing task must receive only the previously verified,
unsigned APK; publish must verify the pinned certificate, package ID, version,
checksum and immutable tag. Set Android release as not-latest so browser
download links remain valid. Retain source licence and upstream attribution.

Native compilation, lint and screenshot evidence must be recorded separately for the exact candidate. Pure Java checks alone do not establish Android runtime parity. Do not publish until the remaining rows are verified.
