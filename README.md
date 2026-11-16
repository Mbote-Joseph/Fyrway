<p align="center">
  <img src="brand/Logos/Fyrway_Horizontal_Light.svg" alt="Fyrway" height="64">
</p>

<p align="center"><strong>Keep work moving.</strong><br>
Project planning for Mac, iPhone and Android. Fyrway (pronounced <em>FIRE-way</em>) keeps freelance client work,
a thesis, a senior project, side projects and personal projects in one local-first workspace.</p>

## Download Fyrway

| Platform | Installer | Requirements | Install |
| --- | --- | --- | --- |
| Android | `Fyrway-Android.apk` (universal, signed release APK) | Android 7.0 (API 24) or newer · tested on Android 15 and 11 emulators | **Pending release** |
| Mac (M1 and newer Apple Silicon) | `Fyrway-macOS-arm64.dmg` | macOS 13 Ventura or newer, Apple Silicon (arm64) | **Pending release** |
| iPhone (incl. iPhone 14 Pro Max) | TestFlight invitation, then App Store | iOS 15 or newer | **Pending release** |

No release has been published yet. Each row will link to its download only after a
signed artifact has been published and verified. Release notes and `SHA256SUMS.txt` will be
at `/releases/latest` for the actual repository. See [release status](#release-status) for what each platform still needs.

### Install and update

- **Android:** download `Fyrway-Android.apk`, open it, and allow installs from your browser or file manager when Android asks.
  To update, install the newer APK over the existing app. Your data is kept, because every release is signed with the same key and app ID.
  Verify the download with `shasum -a 256 Fyrway-Android.apk` against `SHA256SUMS.txt`.
- **Mac:** open `Fyrway-macOS-arm64.dmg` and drag Fyrway to Applications. To update, replace the app in Applications.
  Data stays in `~/Library/Application Support/Fyrway`.
- **iPhone:** accept the TestFlight invitation, install TestFlight, then install Fyrway. TestFlight and App Store installs update automatically.
- **Uninstall and data export:** first export your data from **Settings → Data → Export JSON backup**. Then remove the app as usual for your platform.
  Uninstalling deletes the on-device database. A synced workspace stays on your sync server until it is removed there: delete your
  account in **Settings → Sync & account → Delete account** (removes every workspace you own on the server, its records, invoices and
  attachments, and your memberships), or, as the workspace owner, call `DELETE /api/workspaces/{id}` on the API. The app does not offer
  per-workspace server deletion; **Settings → Data → Delete workspace data** clears only this device.

## Screenshots

| Today | Gantt (dark) | iPhone 14 Pro Max layout |
| --- | --- | --- |
| ![Today dashboard](docs/screenshots/app-today.png) | ![Gantt chart with critical path in dark theme](docs/screenshots/app-gantt-dark.png) | ![Today on iPhone size](docs/screenshots/app-mobile-today.png) |
| ![Invoices subtotaled per currency](docs/screenshots/app-invoices.png) | ![Flow report](docs/screenshots/app-reports-flow.png) | ![Android app](docs/screenshots/android-today.png) |

These screenshots show the working app with synthetic demo data from **Settings → Data → Load demo data**.
They come from `client/e2e/screenshots.spec.ts`, plus the Android emulator, the iOS simulator and the packaged Mac app.

## What Fyrway does

- **Today:** what is due next, what is in progress, what is blocked and why, and what to do now, with the reason each item comes next.
  It also lists overdue work, milestones, items waiting for review or feedback, reminders and recent notes. Unpaid invoices are subtotaled per currency.
- **Inbox:** capture a task, idea or note fast, then triage it into a project. Each item stays marked as planned or unplanned.
- **Projects:** Freelance, Thesis, Senior project, Side project and Personal templates. You can edit a template's phases before creating a project.
  Each project has overview, requirements, tasks (list, board and calendar), WBS, Gantt, calendar, notes, risks and issues, activity, and billing for eligible projects.
- **Requirements:** paste a brief or import TXT, Markdown, DOCX or text-layer PDF, and preview what was extracted.
  A review step flags missing acceptance criteria, duplicates, vague wording and requirements with no planned work. A traceability view links each requirement to its tasks.
  AI suggestions are optional and are only sent after you approve.
- **WBS and Gantt:** both are built from the same task and dependency data.
  - WBS: outline codes and roll-ups.
  - Gantt: FS, SS, FF and SF dependencies with lag, working days and holidays, critical path, conflicts, a reschedule preview, baselines and a table view.
  - Both export to CSV and PDF.
- ***The Phoenix Project*'s Three Ways:**
  - Flow: work-in-progress limits with a logged override.
  - Feedback: review criteria, blockers and feedback timestamps next to the work.
  - Continual learning: retrospectives, a decision log, lessons, and experiments that become tasks or templates.
  - A flow report (lead and cycle time, blocked time, aging work, planned versus unplanned) is built from real event history.
- **Notes:** typed notes, color-coded sticky notes and handwriting on every project and task.
  Handwriting works with a finger, pen or mouse, with pen, highlighter, eraser, undo/redo and zoom/pan. Strokes are stored as editable vector data and export to PNG and PDF.
- **Reminders:** one-off and recurring reminders at several offsets, with snooze and privacy mode. The OS schedules them on iOS, Android and Mac, so they arrive even when the app is closed.
- **Invoices:** USD, AED and KES, with exact decimal arithmetic and documented rounding. You can bill tracked time or approved milestones, and nothing can be billed twice.
  You can record partial payments, export PDF and CSV, print and share. Personal projects cannot be billed.
- **Local first:** no account is needed and everything lives in SQLite on your device. Sync is opt-in per workspace and handles conflicts explicitly. It never silently drops local work.

## Architecture

Angular 20 shared UI → Capacitor 8 (iOS, Android) and Electron 45 (Mac, arm64) → optional Django 5.2 LTS + PostgreSQL sync server.
See [docs/architecture.md](docs/architecture.md).

| Path | Contents |
| --- | --- |
| [`client/`](client/) | Angular 20 app, domain logic (`src/app/core/domain`), SQLite store, Capacitor `ios/` and `android/` projects, Vitest and Playwright tests |
| [`desktop/`](desktop/) | Electron main process and preload, validated IPC, `node:sqlite`, Swift reminder helper, electron-builder |
| [`server/`](server/) | Django REST API: accounts, workspaces, sync, billing authority, attachments, jobs, reporting, OpenAPI |
| [`brand/`](brand/) | Fyrway brand kit (logos, tokens, platform icons) |
| [`docs/`](docs/) | Architecture, scheduling, metrics, reminders, sync, billing, platform and release guides |

## Developer setup

Requirements: Node 22 LTS, Python 3.13 (or 3.12), Docker. Optional: Xcode 26 for iOS and Mac, Android Studio with JDK 21 for Android.

```sh
./scripts/bootstrap.sh   # installs client, desktop and server deps; starts PostgreSQL; runs migrations
make client              # browser preview at http://localhost:4200 (local-only, no account)
make server              # sync API at http://localhost:8000, OpenAPI UI at /api/docs/
make desktop             # Electron app using the local client build
make test                # client unit + build, server pytest (PostgreSQL), desktop tests
make e2e                 # Playwright UI tests: desktop and iPhone 14 Pro Max viewports
make android | ios | mac # signed APK, iOS simulator build, arm64 DMG → release-artifacts/
```

More detail in [docs/development.md](docs/development.md), [docs/server.md](docs/server.md),
[docs/desktop.md](docs/desktop.md), [docs/mobile.md](docs/mobile.md), [docs/signing.md](docs/signing.md) and [docs/release.md](docs/release.md).

## Documentation

- [Architecture and data model](docs/architecture.md)
- [API](docs/api.md) (`server/openapi.yaml`)
- [Scheduling rules](docs/scheduling.md)
- [Flow metrics](docs/metrics.md)
- [Reminders](docs/reminders.md)
- [Backup and restore](docs/backup-restore.md)
- [Feature-to-evidence checklist](docs/evidence.md)
- [Changelog](CHANGELOG.md)

## Release status

| Platform | Built and checked locally | Missing before public release |
| --- | --- | --- |
| Android | Signed universal release APK and AAB. `apksigner` verified v2 and v3 signatures. Installed and updated in place on the Android 15 emulator, and launched on Android 11. | A GitHub remote plus the `android-signing` environment secrets (the existing key from `~/.fyrway-signing`), then an authorized tag release. |
| Mac | arm64 DMG builds and the packaged app runs. Signed with an Apple Development identity, so Gatekeeper rejects it as expected. | A Developer ID Application certificate plus notarization credentials (App Store Connect API key), then an authorized release. |
| iPhone | Simulator build runs on the iPhone 16 Plus, which has the same 430×932 pt screen as the iPhone 14 Pro Max. | An Apple Developer Program team with App Store distribution, an App Store Connect API key, and a TestFlight group. |
| Sync server | Docker image, compose stack, and a backup/restore check that was actually run. | A production HTTPS host, with `FYRWAY_API_BASE_URL` set before building a sync-enabled release. |

## License and brand

The fonts are Open Sans (SIL OFL 1.1) and DejaVu Sans Mono (Bitstream Vera license). Both are bundled in `client/public/fonts`.
Third-party packages keep their own licenses, listed in **Settings → About**.
The Fyrway name and trade dress have not been legally cleared, per the brand kit.
