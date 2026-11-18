# Changelog

All notable changes to Fyrway. Versions follow semantic versioning; platform build numbers are listed in `docs/release.md`.

## 1.0.0 — unreleased

First complete build. It is not published yet; see the release status in the README.

- Local-first Angular 20 client: Today, Inbox, Projects, Calendar, Notes, Clients, Invoices, Reports, Settings, Search, Learning.
- Five project templates (Freelance, Thesis, Senior project, Side project, Personal). Phases can be edited before a project is created.
- Simple tasks: a new project only gets the tasks you add, each just a name, due date and urgency. Template tasks are opt-in suggestions, and adding a task inside a project asks for the same three things.
- Requirements register with paste, TXT, MD, DOCX and PDF import, a review step and traceability. AI suggestions are optional and only sent after you approve.
- WBS and Gantt built from the same data. FS/SS/FF/SF dependencies with lag, working-day calendars, critical path, baselines, reschedule preview, and CSV/PDF export.
- Three Ways workflow: WIP policies with a logged override, "why next" ranking, feedback tracking, retrospectives, decisions, lessons, experiments, and a flow report.
- Notebooks on every project and task: typed notes, sticky notes, and vector handwriting with PNG/PDF export.
- OS-scheduled reminders on iOS (local notifications, plus AlarmKit on iOS 26 and later), Android (channels, exact alarms with an inexact fallback, restored after reboot) and Mac (a native helper that delivers with the app quit).
- Invoicing in USD, AED and KES with exact decimal arithmetic. Per-issuer atomic numbering, idempotent issue and payment actions, and no double billing.
- Opt-in sync to the Django 5.2 LTS server, with outbox, idempotency keys, cursors, tombstones and explicit conflict resolution.
- Accounts: a welcome screen to sign in or create an account (first and last name, username, email, phone, password) or continue on the device. Sign in with an email or username, or with Google (server-side OAuth with a PKCE-bound one-time code). Signing in syncs automatically: a new device downloads the account's workspace; the first device uploads its own. Settings → Account edits the profile and password and signs out other devices.
- Today greets you ("Good morning/afternoon/evening, Name") with a one-line summary, shows a task card only when it has tasks, and offers sample tasks on a fresh workspace.
- Electron arm64 Mac app with a sandboxed renderer and validated IPC. Capacitor iOS and Android apps.
