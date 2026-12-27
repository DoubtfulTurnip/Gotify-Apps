# Gotify-Ext complete refresh

Approved 28 December 2026. Preserve the existing extension identity, saved client connections, per-app icons, Markdown, theme preferences and pop-out. Do not modify server CORS or credentials, log tokens, expose homelab details, or add broad default access.

## Approach

- Cosmetic-only changes do not address silent delivery failure. A new native companion or server plugin would add installation and maintenance. Improve the existing MV2 extension directly with separate testable modules.
- Inbox: compact Gotify indigo/charcoal, light and dark, accessible controls, clear priority and status, previews with expansion, filters/search, grouping, safe explicit read/delete/remote image actions.
- Setup: validate server and token, request server-specific host permission, probe REST and WebSocket independently, provide precise copyable configuration with detected origin and server generation, explicit polling mode if necessary. Preserve prior connections; authentication and network boundaries unchanged.
- Reliability: one persistent background delivery manager per configured connection, bound reconnect/backoff, browser alarm and online recovery, token-authenticated REST catch-up without arbitrary redirects, durable numerical IDs and cursors (no message content stored), no duplicate counts, visible state, separate per-server records. Popup reads those records and listens for internal updates and can mark messages read explicitly. Persist state before badge changes; never report healthy when reconciliation fails. No need for a live server test until synthetic coverage passes.
- Test normal and abnormal closes, authentication refusal, missed messages, cursor checkpoint, read/duplicate behavior, browser restarts, server removal or change, noninvasive setup, responsive layout, remote media and keyboard accessibility.
