# Fyrway for Mac (Electron, Apple Silicon)

`desktop/` packages the Angular client as **Fyrway.app** (`app.fyrway.desktop`, version 1.0.0, build 1) for
arm64 Macs.

| Item | Value |
| --- | --- |
| Electron | 45.3.3 (Chromium 156, Node 24.22.3), pinned exactly |
| electron-builder | 26.18.1 |
| Minimum macOS | **13.0 Ventura**. Taken from Electron 45.3.3's own `LSMinimumSystemVersion` (13.0); Chromium dropped macOS 12. Set as `mac.minimumSystemVersion` and in the helper's Info.plist. |
| Architecture | arm64 only (Apple Silicon: M1 and later) |
| Artifact | `desktop/release/Fyrway-macOS-arm64.dmg` (copied to `release-artifacts/`) |
| SQLite | built-in `node:sqlite` (`DatabaseSync`), checked inside Electron 45 (`sqlite 3.54.1`); no native addon to rebuild |

## Commands

```bash
cd desktop
npm ci
npm run start            # build TS, stage a production client build if missing, launch (app://fyrway)
npm run start:live       # use ../client/dist/client/browser as-is (e.g. while `ng build --watch` runs)
npm run test:unit        # node:test: IPC guard, validators, protocol handler, webPreferences
npm run test:e2e         # Playwright _electron smoke test against the unpackaged app
npm run dist:mac         # tsc → ng build (isolated output) → icon.icns → FyrwayReminders.app → DMG
FYRWAY_MAC_IDENTITY="Apple Development" npm run dist:mac      # local signed test build (helper notifications work)
npm run test:e2e:packaged                                      # e2e against release/mac-arm64/Fyrway.app
FYRWAY_VERIFY_OS_REMINDERS=1 npm run test:e2e:packaged         # + real OS reminder test (needs permission)
```

The scripts unset `ELECTRON_RUN_AS_NODE`. Some IDE terminals (including the one used to build this) export it,
and it makes `electron .` behave like plain Node.

Environment overrides: `FYRWAY_CLIENT_DIR` (web bundle dir), `FYRWAY_USER_DATA` (isolated profile for
tests), `FYRWAY_API_BASE_URL` (sync API origin, also added to CSP `connect-src`), `FYRWAY_HIDDEN=1` (do not
show the window), `FYRWAY_DEVTOOLS=1`. The packaged sync endpoint lives in
`desktop/config/app-config.json` (`apiBaseUrl`; empty means local-only). Development builds also allow
`http://localhost:8000` and `http://127.0.0.1:8000`.

## Layout

```
desktop/
  src/main.ts            app lifecycle, app:// protocol, window, hardening, IPC registration, deep links
  src/preload.ts         contextBridge → frozen window.fyrway (self-contained; sandboxed preload)
  src/protocol.ts        app://fyrway/ handler (traversal-safe, MIME incl. .wasm/.mjs, SPA fallback, CSP)
  src/webprefs.ts        the one secure webPreferences set + allowed permissions
  src/menu.ts            macOS menu + shortcuts → `menu:command`
  src/helper.ts          FyrwayReminders.app wrapper
  src/ipc/guard.ts       sender-origin guard + argument validators + SQL policy
  src/ipc/db.ts          node:sqlite, WAL, batch transactions
  src/ipc/secure.ts      safeStorage (Keychain-backed) credentials file
  src/ipc/files.ts       save/open dialogs, print, HTML → PDF
  src/ipc/notifications.ts  reminder engine (Electron notifications + helper hand-off)
  native/FyrwayReminders/   Swift helper (main.swift, Info.plist, entitlements), built by native/build-helper.sh
  electron-builder.config.js, build/ (icon.icns, entitlements), scripts/ (make-icns, stage-client)
  tests/unit/*.test.ts, tests/e2e/*.spec.ts
```

## Security model

- **Renderer**: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` (also in workers and
  subframes), `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`,
  `experimentalFeatures: false`, `navigateOnDragDrop: false`. DevTools are disabled in packaged builds. The
  `remote` module was removed from Electron in v14, so there is nothing to disable. `<webview>` attachment is
  refused in `will-attach-webview`.
- **Content**: only `app://fyrway/` (a privileged standard and secure scheme served by `protocol.handle`).
  Paths are decoded, normalized and confined to the bundle root (403 otherwise). Real missing assets return
  404; extension-less routes fall back to `index.html`. Every response carries a strict CSP:
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-<inline boot script>'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' <api origin> [dev: localhost:8000]; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`.
  When serving `index.html`, the handler hashes the inline theme script and un-defers Angular's
  `onload="this.media='all'"` stylesheet (an inline handler the CSP would block). It also pins
  `<base href="/">` so reloading a deep route works.
- **Network**: as a second layer behind the CSP, `webRequest.onBeforeRequest` cancels every request that is
  not `app://fyrway`, `data:`, `blob:` or the configured API origin.
- **Navigation**: `will-navigate`, `will-redirect` and `will-frame-navigate` to anything outside
  `app://fyrway` are blocked. `window.open` is always denied. Validated `https:`/`mailto:` links open in the
  system browser through `shell.openExternal`.
- **Permissions**: only `notifications` and `clipboard-sanitized-write` (write-only clipboard for "copy"
  buttons), and only for `app://fyrway`. Device, HID, serial, camera, microphone and geolocation are denied.
- **IPC**: every `ipcMain.handle` goes through `guarded()`. It first checks that
  `event.senderFrame.url` starts with `app://fyrway/` (a parsed URL with host `fyrway`), then validates
  argument types, lengths and allowed keys. Anything else is rejected with `IPC rejected: …`.
- **SQL trust boundary.** SQL text comes from the renderer, which is our own bundled code: other origins
  cannot reach IPC, and the CSP blocks injected script. Main still enforces these rules:
  - one statement per call, at most 20 000 characters and 999 parameters;
  - parameters must be null/number/string/bigint/bytes;
  - `ATTACH`/`DETACH`, `load_extension`, `VACUUM INTO`, `readfile`/`writefile` and transaction-control
    statements are rejected;
  - only read-mostly PRAGMAs are allowed (`user_version`, `foreign_keys`, `table_info`, …);
  - `allowExtension: false`.
  The database file is the app's own `userData/fyrway.sqlite`, so even a compromised renderer can only touch
  the app's own tables. That is the boundary, and it is the same data the renderer already owns.
- **Credentials**: `safeStorage` encrypts values with a key held in the macOS Keychain ("Fyrway Safe Storage").
  Ciphertext is stored in `userData/secure-store.json` (mode 0600). If encryption is unavailable, the store
  refuses to save rather than writing plaintext.
- **Printing/PDF**: HTML is rendered in a hidden, sandboxed window with JavaScript off, on a separate session
  that cancels every non-`file:`/`data:` request.

## `window.fyrway` (preload API, frozen)

```ts
window.fyrway = {
  isElectron: true, platform: 'darwin',
  config: { apiBaseUrl: string, version: string },
  db:      { query(sql, params?), batch([{sql, params?}]), info() → {file, journalMode} },
  secure:  { get(key), set(key, value), remove(key), available() },
  files:   { save(name, mime, data) → boolean, pick(accept[]) → {name, mime, data}|null,
             print(html, title) → boolean, savePdf(html, name) → boolean, htmlToPdf(html, title) → Uint8Array },
  notifications: { permission(), requestPermission(), capabilities(), schedule(OsNotification[]),
                   cancel(osIds[]), pending(), onAction(cb) → unsubscribe },
  onDeepLink(cb: (path: string) => void) → unsubscribe,
  onMenuCommand(cb: (cmd: string) => void) → unsubscribe,
  openExternal(url) (https/mailto only), appInfo(),
}
```

`client/src/app/core/platform/electron-platform.ts` wraps it as `createElectronPlatform(): PlatformBridge`. It
also exports `DESKTOP_MENU_COMMANDS`, `onDesktopMenuCommand(cb)` (does nothing outside Electron) and the
`FyrwayDesktopApi` type.

### Menu commands (for the UI team)

Bind with `onDesktopMenuCommand((cmd) => …)` or `window.fyrway?.onMenuCommand(…)`. The event is
`menu:command` with a string payload:

| Shortcut | Command |
| --- | --- |
| ⌘N | `task.new` |
| ⇧⌘N | `project.new` |
| ⌘K | `search` |
| ⌘I | `inbox.capture` (quick capture to Inbox) |
| ⌘1 … ⌘9 | `nav.today`, `nav.inbox`, `nav.projects`, `nav.calendar`, `nav.notes`, `nav.clients`, `nav.invoices`, `nav.reports`, `nav.settings` |
| ⌘, | `nav.settings` |

The menu also has standard Edit, Window, zoom, full screen, ⌥⌘N "New Window" (re-opens the window), and
Reload/DevTools in development only.

### Deep links

`fyrway://open?path=/tasks/<id>` or `fyrway://tasks/<id>`. The scheme is registered by electron-builder
(`CFBundleURLTypes`) and `app.setAsDefaultProtocolClient('fyrway')`, and handled in `open-url`. A link that
carries `reminderId` (a helper notification click) is delivered as `notifications.onAction({action:'open', deepLink})`.
Other links go to `onDeepLink(path)`. Links are queued until the renderer subscribes.

## Reminders on macOS

| Mode | Supported? | How |
| --- | --- | --- |
| App open | Yes | Main-process timers (not renderer timers) show Electron `Notification`s with **Snooze 10 min** and **Dismiss** (`closeButtonText`). A click focuses or re-creates the window and emits `open` with the deep link. |
| Window closed | Yes | Closing the window does not quit (macOS convention): Fyrway stays in the Dock and the engine keeps firing. A Dock click re-opens the window. |
| App quit | Yes, **once "Fyrway Reminders" notifications are allowed** | On `before-quit`, the full future schedule is handed synchronously to `Fyrway.app/Contents/Helpers/FyrwayReminders.app`, which registers `UNCalendarNotificationTrigger` requests (with an explicit time zone, so the delivery time stays fixed). macOS delivers them. A click launches the helper, which opens `fyrway://open?path=…&reminderId=…` and so launches or activates Fyrway. Snooze reschedules +10 min inside the helper; snooze and dismiss are appended to `~/Library/Application Support/Fyrway/reminder-actions.jsonl`, which Fyrway reads on launch and activation. |
| Mac asleep | Delivered on wake | On `powerMonitor` `suspend`, the full schedule is handed to the helper. macOS delivers due notifications on wake. On `resume`, Fyrway reads the helper's `delivered` list so nothing is shown twice. Fyrway does not wake a sleeping Mac. |

How duplicates are avoided while running: the helper holds only items more than 60 s in the future, and
60 s before an item is due the app removes it from the helper and shows it itself. Schedule and cancel calls
re-sync the helper (`schedule <file> --replace`, debounced).

Alarm mode on macOS is a time-sensitive notification (`interruptionLevel = .timeSensitive`; without the
time-sensitive entitlement it behaves as `active`). There is no third-party alarm API on macOS, and Focus or
Do Not Disturb can still silence it. All of this is reported in `capabilities().notes`, together with
the helper's live permission state (`closedApp: 'helper'` only when authorized).

**First run needs a human click.** The first `requestPermission()` (or `FyrwayReminders authorize`) shows
macOS's "Fyrway Reminders would like to send notifications" prompt. If it is denied, enable it in System
Settings → Notifications → Fyrway Reminders. Ad-hoc-signed helpers are refused by macOS ("Notifications are
not allowed for this application"), so the helper must be signed with a real identity (see docs/signing.md).

### Helper CLI

```
FyrwayReminders authorize | status | schedule <json-file> [--replace] | cancel <osId>[,<osId>…] | list | delivered | version
```

Output is one JSON line. The JSON file is `{"items":[{osId,title,body,at,sound,mode,reminderId,key,deepLink}]}`.
Notification ids are `fyrway.<osId>`.

## Verification log (2026-11-16, MacBook Apple Silicon, macOS 26.2)

| Check | Command | Result |
| --- | --- | --- |
| node:sqlite in Electron 45 | `electron probe.js` | `node 24.22.3 electron 45.3.3 chrome 156.0.8078.100 rows [{"a":1}] sqlite 3.54.1` |
| Min macOS | `PlistBuddy -c "Print :LSMinimumSystemVersion" Electron.app/Contents/Info.plist` | `13.0` |
| Unit tests | `npm run test:unit` | 7/7 pass (webPreferences, IPC guard rejects `https://evil…`, `app://evil/`, `file://`, `data:`, `devtools://`, empty sender; SQL policy; payload schemas; deep links; protocol traversal/MIME/CSP) |
| E2E (unpackaged) | `npm run test:e2e` | 11 passed, 1 skipped (OS test is opt-in) |
| E2E (packaged .app) | `npm run test:e2e:packaged` | all smoke tests pass on `release/mac-arm64/Fyrway.app`. Title `Fyrway`, URL `app://fyrway/`; `window.fyrway` frozen with exactly the API above; `require`/`process`/`module`/`Buffer` undefined; webPreferences asserted; WAL journal, Uint8Array blob round-trip, atomic batch rollback, `ATTACH` rejected; safeStorage round-trip; **a `data:` page loaded with the same preload gets `IPC rejected: untrusted sender`**; `window.open`/`file://` navigation blocked; `.wasm` → `application/wasm`, `.mjs` → `text/javascript`, `/projects/123` → index.html + CSP, `/nope.js` → 404, encoded traversal refused; menu accelerators and `menu:command` delivery; window close keeps the app alive and `activate` re-opens it; no CSP violations while the Angular shell boots. |
| **Closed-app reminder (real OS)** | `FYRWAY_VERIFY_OS_REMINDERS=1 npm run test:e2e:packaged` | Scheduled two reminders through `window.fyrway.notifications.schedule`, then **quit Fyrway** (`Fyrway running after quit: no`). `FyrwayReminders list` → both pending in macOS: `fyrway.900001 at 2026-11-16T12:40:07Z` and `fyrway.900002 at 2026-11-16T14:38:27Z`. ~100 s later, with Fyrway still not running, `FyrwayReminders delivered` → `fyrway.900001 deliveredAt 2026-11-16T12:40:07.000Z`. Passed in 1.7 min. |
| Helper permission | `FyrwayReminders status` | first run (ad-hoc): `authorization: notDetermined`, then `requestAuthorization` refused with "Notifications are not allowed for this application". After signing with the Apple Development identity, the prompt appeared and was answered by a human; now `authorization: authorized, alert: enabled, sound: enabled` |
| Architecture | `lipo -archs …/Fyrway.app/Contents/MacOS/Fyrway`; `file …` | `arm64`; `Mach-O 64-bit executable arm64`. Helper `arm64` |
| Info.plist | PlistBuddy | `app.fyrway.desktop`, `1.0.0`, build `1`, `LSMinimumSystemVersion 13.0`, URL scheme `fyrway` |
| Signature | `codesign --verify --deep --strict --verbose=2 Fyrway.app` | `valid on disk`, `satisfies its Designated Requirement`. Helper: `Identifier=app.fyrway.desktop.reminders`, hardened runtime flag `0x10000(runtime)` |
| Gatekeeper | `spctl --assess --type execute -vv Fyrway.app`; `spctl --assess --type open --context context:primary-signature -vv Fyrway-macOS-arm64.dmg` | **rejected** (`origin=Apple Development: …`). Expected: no Developer ID and no notarization on this machine. |
| DMG install | `hdiutil attach -nobrowse -readonly Fyrway-macOS-arm64.dmg`; `open -n "/Volumes/Fyrway 1.0.0/Fyrway.app"`; `pgrep -fl` | Volume contains `Applications` and `Fyrway.app`; the app in the image is `Mach-O 64-bit executable arm64` and passes `codesign --verify --deep --strict`. After launch, `pgrep` showed the process running (pid 5869). It was then terminated and the image detached. |
| Artifact | `shasum -a 256 release-artifacts/Fyrway-macOS-arm64.dmg` | `1d38779a6dcd4b62446d152b0f9e0b2b974b4c3fc3fb2bedca5be0ac8cda8160` (122,635,075 bytes; signed with the local Apple Development identity: a test build, **not distributable**) |

Not verified: the Mac-asleep path was not exercised, because putting the build machine to sleep was not
acceptable during this session. It relies on macOS delivering pending `UNNotificationRequest`s on wake
(documented OS behavior) plus the `resume` de-duplication code. To check it manually: schedule a reminder
2 minutes out, choose  → Sleep, wake after 3 minutes, and confirm exactly one notification.
Electron notification action buttons (Snooze) were not clicked by a human in this session.
