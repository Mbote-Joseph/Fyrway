# Feature-to-evidence checklist (v1.0.0, 2026-11-16)

**Legend**

- **Auto:** an automated test that passed in the final run.
- **Device:** a manual check on an emulator, simulator or this Mac.
- **Config:** configured but not exercised here, with the reason given.

**Final test runs**

| Suite | Result |
| --- | --- |
| Client unit (`client`, `npx vitest run`) | 455 passed |
| Client E2E (`npx playwright test`) | 99 passed, 2 opt-in screenshot tests skipped; desktop plus the iPhone 14 Pro Max viewport (430×932) |
| Server (`make -C server check`) | ruff clean; migration and OpenAPI drift checks pass; 204 pytest passed on PostgreSQL 17 |
| Desktop (`desktop`) | 7 unit; 11 packaged-app E2E passed, 1 opt-in |
| Lint (`client`, `npm run lint`) | 0 problems, with the Angular template accessibility rules on |

## 1. Architecture and repository

| Requirement | Evidence |
| --- | --- |
| Angular 20 (pinned 20.3.35), strict TypeScript and templates, standalone components, lazy routes, signals, typed forms | `client/package.json`, `client/tsconfig.json`, `client/src/app/app.routes.ts`; production build has 0 warnings |
| Capacitor iOS and Android projects committed | `client/ios`, `client/android` (commit e4f7acb) |
| Electron arm64: sandbox, context isolation, no Node in the renderer, validated IPC | Auto: `desktop/tests/unit/guard.test.ts`, `desktop/tests/e2e/smoke.spec.ts` (`require` undefined, IPC from an untrusted origin rejected, navigation blocked, ATTACH rejected) |
| Django 5.2.19 LTS + DRF + PostgreSQL, organised by domain, OpenAPI | `server/`, `server/openapi.yaml`; Auto: `make -C server check` |
| On-device SQLite behind an adapter; local-only use with no account | `core/data/migrations.ts`, `sqljs-adapter.ts`, `electron-platform.ts` (`node:sqlite`), `capacitor-platform.ts`; Auto: `core/data/store.spec.ts` |
| Durable background worker | `server/jobs`; Auto: `server/tests/test_jobs.py` |
| Readiness checks; backup and restore | Auto: `test_core.py`; Device: `server/scripts/verify-backup.sh`, run and recorded in `docs/backup-restore.md` |
| One-command bootstrap | `scripts/bootstrap.sh`, root `Makefile` |
| Secrets and signing kept out of source control | `.gitignore`; Android key kept in `~/.fyrway-signing` (`docs/signing.md`) |

## 2–3. Navigation, templates, daily work

| Requirement | Evidence |
| --- | --- |
| Today, Inbox, Projects, Calendar, Notes, Clients, Invoices, Reports, Settings; compact mobile tab bar plus More | Auto: `shell.spec.ts` › shell navigation reaches every main destination (@mobile) |
| Keyboard shortcuts (⌘N, ⌘K, ⌘I, ⌘1–9) and the Mac menu | Auto: `shell.spec.ts`, `daily.spec.ts` › keyboard; `daily-search.spec.ts`; Electron menu: `docs/desktop.md` |
| Five templates with editable phases, including the thesis and senior project milestones | Auto: `planning.spec.ts` › creates one project of each template type…; thesis template phases can be edited…; `templates.spec.ts` |
| Today: overdue, blocked work with reasons, do next with reasons, invoices per currency | Auto: `daily.spec.ts` › Today shows overdue, due-today and blocked work with its reason (@mobile); screenshot `docs/screenshots/app-today.png` |
| Inbox triage that keeps planned or unplanned | Auto: `daily.spec.ts` › Inbox capture triages into a project task and keeps it unplanned |
| Board with a non-drag alternative; WIP policy with a logged override | Auto: `daily.spec.ts` › board moves cards with buttons and the WIP override is logged with its reason; `flow.spec.ts` |
| Timer and time logs that survive a reload | Auto: `daily.spec.ts` › timer keeps running across reload… (@mobile) |
| Risks, issues, change requests, baselines, archive, trash, export | Auto: `planning.spec.ts`; `settings.spec.ts` (trash restore, JSON export and import) |
| Offline local search | Auto: `daily-search.spec.ts` › search works offline… (@mobile); `search.spec.ts` (10k docs in under 50 ms) |

## 4. Requirements, WBS, Gantt

| Requirement | Evidence |
| --- | --- |
| Pasted brief → preview → register → review findings | Auto: `planning.spec.ts` › brief → requirements → review → WBS → Gantt with exports |
| TXT, MD, DOCX and text-layer PDF import; scanned pages reported | Auto: `importers.spec.ts` (real DOCX via JSZip, 3-page PDF with a blank page flagged) |
| Deterministic offline generator; AI only after approval, shown as a diff, approved items untouched | Auto: `wbs.spec.ts`, `ai.spec.ts`, `test_reporting_ai.py` (501 without a key, `/api/ai/status`) |
| WBS codes, roll-up, reorder, CSV and PDF; Gantt table view, CSV and PDF | Auto: `planning.spec.ts` (download contents checked), `wbs.spec.ts`, `export.spec.ts` |
| Critical path, lag, SS/FF/SF, holidays, cycle and cross-workspace rejection, rescheduling that keeps constraints | Auto: `schedule.spec.ts` (2,000 tasks and 3,000 dependencies in about 20 ms); `planning.spec.ts` › dependencies reject loops…; server `test_rules.py` |
| Baselines and overdue | Auto: `planning.spec.ts` › …baselines show slips; overdue tasks are flagged; `baseline.spec.ts` |
| Same data in WBS, Gantt, calendar and dashboard | Auto: `planning.spec.ts` (a WBS rename shows in the Gantt table) |

## 5. Three Ways

| Requirement | Evidence |
| --- | --- |
| Flow metrics from event history, linked to filtered work | Auto: `flow.spec.ts`, `reports.spec.ts` (link to `/tasks?ids=`); definitions in `docs/metrics.md` |
| Retrospective actions become tasks; lessons become templates; experiments | Auto: `daily-learning.spec.ts` (both tests) |
| Learning objectives (success criteria, resources, practice tasks, reflection, achieve and raise a skill) and skills (levels 0–5, practice log, streak, weekly minutes); searchable | Auto: `client/e2e/learning-growth.spec.ts`; `learning.spec.ts`; server `test_learning.py` (nested shapes, http(s)-only resources) |

## 6. Notebooks

| Requirement | Evidence |
| --- | --- |
| Sticky notes and handwriting on task and project pages; persist after a restart | Auto: `notes.spec.ts` › sticky and sketch on a task page persist across reload; …project notebook persist; export PNG and PDF |
| Finger drawing (touch pointers) at iPhone size | Auto: `notes.spec.ts` › finger drawing works with touch pointers… (@mobile) |
| Offline editing; delete with undo | Auto: `notes.spec.ts` › notes can be edited offline…; deleting a note offers Undo |
| Concurrent handwriting edits keep both versions | Auto: `sync.spec.ts` (domain), `sync.service.spec.ts` › note keep-both |
| Typed notes are rich text: paragraph style, font, size, bold/italic/underline/strike/code, theme-aware colours and highlights, bulleted/numbered/check lists, alignment, quote, code block, divider, links, undo/redo; keyboard shortcuts; toolbar is one Tab stop with arrow keys | Auto: `client/e2e/rich-notes.spec.ts` (formatting persists across reload; Markdown and PDF export keep it; toolbar keyboard and phone width) |
| Pasted or synced note HTML is sanitised (no scripts, event handlers, images, unsafe links or foreign styles) | Auto: `rich-notes.spec.ts` › pasted content is cleaned; `rich-text.spec.ts` (allow-lists, Markdown link safety); server `test_sync.py` › note with formatted body |

## 7. Reminders

| Requirement | Evidence |
| --- | --- |
| Reconciliation is idempotent; dedup, snooze, edit, completion, DST and timezone changes, clock jumps, privacy | Auto: `reminders.spec.ts`, `recurrence.spec.ts`, `reminder-scheduler.service.spec.ts`; E2E `client/e2e/reminders.spec.ts` (permission denied falls back to in-app) |
| Mac: delivered with the app quit | Device: helper scheduled two reminders, Fyrway quit, one delivered at 12:40:07Z (`docs/desktop.md`); opt-in Auto: `reminders-os.spec.ts` |
| Android: channels, exact alarms denied → inexact, restored after reboot | Device: Medium_Phone_API_35 emulator; `adb reboot` showed alarms restored (`docs/mobile.md`) |
| iOS: local notifications; AlarmKit on iOS 26 and later with a fallback | Config + Device: builds and launches on iOS 18.1 (no AlarmKit) and 26.5. The AlarmKit permission prompt and ringing were not tested here |
| Mac asleep; physical-device Focus, silent and OEM battery behaviour | Not tested here; documented in `docs/reminders.md` and `docs/mobile.md` |

## 8. Invoicing

| Requirement | Evidence |
| --- | --- |
| USD, AED and KES invoices issued; rounding; partial and full payment; overdue; PDF; no double billing; personal project rejected; per-currency subtotals | Auto: `client/e2e/billing.spec.ts`; `money.spec.ts` and `test_billing_money.py` against the shared `docs/billing-fixtures.json` (19 cases, both implementations) |
| Atomic numbering; concurrent issue; idempotent retries | Auto: `test_billing_concurrency.py`, `test_billing_commands.py`; `client/e2e/sync.spec.ts` (two devices get FYR-0002 and FYR-0003) |
| Client phone required (email optional), stored internationally with a country code; members have phones; tap a number to chat on WhatsApp | Auto: `client/e2e/payments-contacts.spec.ts` › client phone is required… (@mobile); `phone.spec.ts`; server `test_invoice_contacts.py` |
| Saved payment methods (M-Pesa, bank, PayPal…) chosen per invoice, defaults pre-selected; optional contact person ("Attn"); both printed and locked once issued | Auto: `payments-contacts.spec.ts`; `test_invoice_contacts.py` (validation, locked after issue, client phone in snapshot) |
| Mark as paid with the actual payment date and method; invoice list shows amount, paid and pending per invoice and per currency; filter "Pending payment"; find by number, client, phone or amount; global search by amount and phone | Auto: `payments-contacts.spec.ts`; `search-billing.spec.ts` |
| Every task belongs to a client (individual, group or the built-in "Me (personal)"); the client is required when a task is created; invoices are per client across projects; "Me" tasks and personal projects are never billed; "Me" can't be deleted, archived or invoiced | Auto: `client/e2e/client-tasks-model.spec.ts`; `task-billing.spec.ts` (self never billable, client rate precedence, cross-project per-client picking); `defaults.spec.ts` (deterministic self-client id, same vector as the server); `store.spec.ts` (self client + task backfill migration is idempotent); `server/tests/test_client_kinds.py` (schema, self-client tombstone/archive/spoof rejected, invoices and issue to "Me" refused); `test_seed.py` |
| Issued snapshot locked; audit kept after archive or type change | Auto: `invoice.spec.ts`, `test_billing_commands.py` |

## 9. Data, privacy, sync

| Requirement | Evidence |
| --- | --- |
| Object-level access, roles, token hashing and expiry, throttling, file validation, expiring links | Auto: `test_access.py`, `test_auth.py`, `test_attachments.py` |
| Attachments open on another device: downloaded through a signed link, SHA-256 verified, cached, saved under a safe name; clear messages when unavailable | Auto: `core/services/attachment.service.spec.ts` (5 tests) |
| Accessibility: no WCAG 2.2 AA violations (axe) on every main screen with demo data, light and dark; 200% text at phone width | Auto: `client/e2e/a11y.spec.ts`. Physical-device VoiceOver/TalkBack not tested here |
| Outbox, idempotency, cursors, tombstones, conflicts, two devices, offline edits, duplicate retries | Auto: `client/e2e/sync.spec.ts` (real Django server), `sync.spec.ts` (1,000-seed fault replay run during development), `test_sync.py` |
| Schema upgrade and rollback; backup restore | Auto: `store.spec.ts` (migrations); Device: `verify-backup.sh` |
| Demo data is opt-in and deletable | Auto: `settings.spec.ts` › demo data can be loaded and removed; `test_seed.py` |

## 10–11. Release and platforms

| Check | Kind | Result |
| --- | --- | --- |
| `Fyrway-Android.apk` signed (v2 and v3), `app.fyrway.mobile` 1.0.0 (1) | Device | apksigner OK. Certificate SHA-256 `92fa59dc…01e985`. Artifact SHA-256 `9dc503fd…66a397c` |
| APK install and in-place update keep data | Emulator (Android 15) | firstInstallTime unchanged after update; screenshot `docs/screenshots/android-today.png` |
| `Fyrway-macOS-arm64.dmg` architecture, codesign, Gatekeeper | This Mac (M-series) | `arm64`; codesign valid; **spctl rejected** (Apple Development identity, not Developer ID); packaged app runs, `docs/screenshots/desktop-launch.png` |
| iOS build and launch | Simulator, iPhone 16 Plus (430×932 pt, same as 14 Pro Max) | Build succeeded; `docs/screenshots/ios-launch.png` |
| CI and tag-triggered release workflows | Config | `.github/workflows/ci.yml` and `release.yml`. Not run: there is no GitHub remote |
| Public release and verification of download links | Blocked | No repository remote, no authorization to publish, no Developer ID or Apple team. See the README release status |
