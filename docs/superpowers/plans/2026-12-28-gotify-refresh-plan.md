# Gotify-Ext complete refresh Implementation Plan

**Goal:** A modern, easier and reliably connected extension without weakening authentication or CORS.

**Architecture:** Existing Angular UI, privileged background manages connections and reconciles server notifications, local storage records connection metadata and unread IDs. Runtime permission setup stays in the user-initiated wizard.

**Tech Stack:** Angular 21, RxJS, Firefox/LibreWolf MV2 WebExtensions, Jasmine/Karma.

**Spec:** docs/superpowers/specs/2026-12-28-gotify-refresh-design.md

## Tasks

- [ ] Add pure delivery-state and paginated reconciliation tests; run failing tests. Implement per-server state, close/error recovery, alarms and explicit read mutations. Test deduplication, restart, auth refusal, retry, paging, removal, status and storage failure.
- [ ] Define connection config deliveryMode, status observable and background message observable in SocketService. Canonical connections stored once; remove popup rewrites. Test duplicate connection removal and stable key.
- [ ] Wizard validates secrets and URLs, obtains scoped permission on user click, tests REST then WebSocket, exact version-aware origin instructions and explicit polling fallback. Test invalid/failed credentials, insecure URL, no redirect and permission denial.
- [ ] Compact inbox and shell: modern Gotify colours, readable labels, balanced actions, unread/priority filters, search/grouping, explicit read and delete confirmation, image privacy. Test popout and keyboard accessibility, no popup-dependent updates.
- [ ] Verify tests, production XPI build, privacy scan, diff, workflow pins. Update README setup, connection and fallback behavior. Keep release and PR merge approval separate.
