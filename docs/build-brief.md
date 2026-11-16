# Fyrway — End-to-End AI Build Prompt

## Your assignment

Act as the lead product engineer, UX designer, QA engineer, and release engineer. Build **Fyrway**, a production-ready project and task management app for **Apple Silicon Macs including the M1**, **iPhone 14 Pro Max**, and **Android with a directly downloadable, signed APK**.

Fyrway is for someone managing freelance client work, a thesis, a senior project, side projects, and personal projects in parallel. Its job is to answer four questions quickly: What is due next? What is in progress? What is blocked? What should I do now? It must connect requirements, schedules, notes, alerts, and client billing to the same underlying work.

**Brand:** Fyrway, pronounced *FIRE-way*. **Tagline:** *Keep work moving.* Look for the supplied `Fyrway_Brand_Kit.zip` and `Fyrway_Brand_Guidelines.pdf`. Extract and use the original phoenix mark, wordmarks, design tokens, and platform icon assets where applicable. Generate matching Android adaptive and legacy launcher icons from the supplied mark, using an appropriate safe area and testing common launcher masks. Use the brand’s Ink, Cream, Ember, Glow, Brick, and Aubergine palette. Preserve the supplied mark’s proportions and support light and dark themes. If the brand inputs are missing, continue with the documented direction and identify which branded assets still need to be incorporated.

**Execution:** Start with a concise architecture and an implementation plan, then build the project. Deliver working source code, database migrations, real workflows, automated tests, setup scripts, distributable artifacts where signing and tools permit, and complete documentation. Exercise each feature through its normal UI. Do not stop with mockups, seeded screens, stub endpoints, architecture diagrams, or a README that claims unfinished work is complete. Use the supplied repository when available. Preserve existing work and use the actual project configuration and remote for release links. Keep private data, credentials, and signing materials out of source control. Do not create or publish a public release without existing authorization.

## 1. Architecture and repository

Use **Angular 20** for all shared product UI and **Django** for the backend. Verify compatible versions in the official documentation and pin the chosen dependency versions. Do not silently upgrade Angular to another major.

- **Shared client:** Use Angular 20 standalone APIs, strict TypeScript and Angular template checking, modern template control flow, lazy routes, typed forms, feature-based modules or folders, and accessibility-friendly components. Use signals for appropriate UI state. Keep planning rules in testable code and keep platform APIs behind typed interfaces.
- **iOS and Android:** Package the built Angular client with Capacitor. Commit the native Xcode and Android Studio projects. Use maintained plugins or thin native bridges for local notifications, secure storage, offline persistence, file import/export, and other hardware or OS features. Pick a supported deployment target compatible with iPhone 14 Pro Max and document Android minimum and tested OS levels.
- **macOS:** Use Electron targeting Apple Silicon `arm64` for the Mac M1 build. Bundle the Angular client locally. Enable sandboxing and context isolation, disable renderer Node integration, and expose only narrowly scoped preload APIs with validated IPC. Never give remote pages access to privileged APIs. Use a Mac-native notification bridge where required for OS-scheduled reminders. Verify the documented minimum macOS version against the chosen Electron version and the intended Apple Silicon target.
- **Backend:** Use a supported Django LTS branch, Django REST Framework, and PostgreSQL. Organize by bounded domain: accounts, workspaces, planning, notes, reminders, billing, sync, and reporting as needed. Keep cross-record mutations transactional. Use a background worker for durable, retryable jobs that need one. Provide OpenAPI, migrations, development seed data, deployment configuration, readiness checks, and backup/restore instructions.
- **Offline and sync:** Bundle the client, use an on-device SQLite store behind a platform adapter, and provide local-only use with no account required. Signed-in sync is opt-in. Configure the API endpoint per environment, with a documented production endpoint before distribution of the sync-enabled release. Store credentials using OS-backed mechanisms. Explain what remains local and what is uploaded.
- **Suggested monorepo:** `client/` for Angular and Capacitor projects, `desktop/` for Electron and Mac helpers, `server/` for Django, `brand/` for the adopted design assets, `docs/` for architecture and release instructions, and `.github/workflows/` for CI. Adapt the layout to existing repository conventions when applicable.

Set stable app and bundle identifiers, align version numbers and platform build numbers, and provide a one-command or short documented development bootstrap. Keep Django server execution separate from the distributed client. Validate licensing of fonts, components, exports, and packaging dependencies before redistribution.

## 2. Product navigation and project types

Build navigation for **Today, Inbox, Projects, Calendar, Notes, Clients, Invoices, Reports, and Settings**, with a compact mobile navigation hierarchy. Provide global search, filters, a fast add action, and on Mac, useful keyboard shortcuts. Keep daily planning visible without requiring the user to open the full project list.

Provide project templates for **Freelance, Thesis, Senior Project, Side Project, and Personal Project**. Each template needs editable example phases and deliverables. Include thesis milestones such as proposal, literature review, methodology, analysis, draft, feedback, and submission. Include senior project milestones such as scope, requirements, design, implementation, validation, report, and presentation. Templates must support adding, removing, and reordering phases.

Support workspaces, projects, clients, milestones, deliverables, tasks, subtasks, checklists, recurring tasks, tags, attachments, descriptions, and custom project fields where useful. Freelance projects may link to a client. Non-personal projects can enable billing, including a billable side or academic project where appropriate. Hide billing for personal projects and reject personal-project invoicing on the backend as well. Existing linked invoices must stay auditable when a project is archived or its classification changes.

## 3. Today dashboard and core workflows

- **Today dashboard:** Show overdue work, today’s deadlines, upcoming work, ongoing projects and progress, blocked work with reasons, the next milestones, pending review or feedback, and upcoming reminders. Display recent notes or a quick capture entry. Show a compact summary of unpaid or overdue invoices only where billing is relevant. Sort and filter by priority, project, time window, type, and status. Open the related detail directly from every actionable item.
- **Inbox:** Capture a task, idea, or note quickly. Triage into a project, assign priority and dates, or archive. Support planned versus unplanned work so incoming requests remain visible during prioritization.
- **Project details:** Provide Overview, Requirements, Tasks, WBS, Gantt, Calendar, Notes, Risks and Issues, Activity, and conditional Billing. Include objective, scope, deliverables, owners, stakeholders or contacts, planned and actual dates, estimates, dependencies, project health with reasons, review criteria, baseline history, and progress.
- **Task details:** Include project, parent or subtasks, priority, status, assignee where applicable, start and due dates, time estimate and actuals, labeled blockers, acceptance checklist, linked requirements, related notes and attachments, reminders, dependencies, and activity. Provide list, board, and calendar views with a non-drag alternative for rearranging items. Use a consistent status model from backlog through done. Track blocked state and its reason visibly.
- **Planning and control:** Include time logs or a timer, manual corrections, weekly capacity and workload, estimate-versus-actual, change requests and scope decisions, risks with probability/impact/owner/mitigation, issues with follow-up, and reusable project templates. Maintain versioned schedule baselines so users can see date or duration changes. Include archive, restore where appropriate, safe trash handling, and data export.
- **Search:** Search project, task, and requirement titles, typed note text, and authorized client or invoice metadata. Index locally for offline use. Handwriting should be searchable by title, tags, and optional transcription only when transcription is implemented and enabled.

## 4. Requirements, WBS, and Gantt

Build a **requirements register** with identifiers, source, priority, description, acceptance criteria, review status, and links to deliverables, tasks, or test evidence. Accept pasted brief text and support import from supported text-based documents (define and test the formats, including TXT, Markdown, DOCX, and text-layer PDF). Preview extraction, preserve import provenance when possible, and report unreadable or scanned pages. Keep original input accessible.

Provide a review step that flags missing criteria, duplicates, tasks with no requirement link where traceability is expected, and requirements without planned work. Provide a traceability view from requirement to deliverable, work package, task, and verification. Keep a deterministic generator functional offline. An optional AI adapter may propose requirements, tasks, estimates, and dependencies only with user approval before transmitting project text. Mark suggestions and assumptions and give users a reviewable diff. Never invent accepted requirements, automatically rewrite an approved plan, or expose API keys in the frontend.

Generate a real **work breakdown structure (WBS)** from the shared project data. Use stable node identifiers and a hierarchy of project → phase or deliverable → work package → task. Show numbered outline codes such as 1.2.3, with editable labels and roll-up progress. Support reordering, expand/collapse, and export to CSV and printable PDF. Let users regenerate a proposal without deleting existing work, notes, or approved edits. Provide a valid draft even when the brief lacks dates or estimates, with missing information labeled.

Build a real **Gantt chart** from the same tasks and dependency records. Include day/week/month zoom, start/end dates, milestone markers, predecessors/successors, date editing, completion, a today marker, baselines, and an accessible table alternative. Compute schedule conflicts, working days and holidays, dependency lag, and a critical path when inputs are sufficient. Define the supported dependency types and scheduling rules in documentation. Reject circular and cross-workspace dependencies. Provide preview and confirmation before bulk rescheduling, preserve manual constraints, and distinguish tentative dates from committed dates. Include CSV and readable PDF export. A change to a task must be reflected consistently in the WBS, Gantt, calendar, and dashboard.

## 5. Put *The Phoenix Project* into the workflow

Implement the Three Ways as operating behavior that users can see and use.

| Principle | Required product behavior |
| --- | --- |
| **Flow** | Visualize the whole workflow, distinguish planned and unplanned work, surface aging and blocked items, highlight likely or confirmed constraints, and enforce configurable WIP policies. Show why an item is next. Allow an explicit, logged override where needed. Support small work packages and hold work back when capacity is unavailable. |
| **Feedback** | Put review criteria, blockers, comments or review notes, and next actions next to the work. Make changed requirements and missed handoffs visible quickly. Record when feedback was requested and resolved. Use activity and status events to show impact across dependencies. |
| **Continual learning** | Provide retrospective templates, decision logs, lessons learned, and time-boxed experiments with a hypothesis, result, and follow-up. Allow actions to become tasks and successful practices to become reusable templates. Keep reporting focused on improving the process rather than ranking people. |

Include a flow report for current WIP, throughput, lead time, cycle time, blocked time, aging work, and planned versus unplanned effort where tracked. Document metric definitions, time windows, and how paused or reopened work is counted. Generate metrics from actual event history. Link reports to the underlying filtered work items.

## 6. Project and task notebooks

Every project and task must have a **Notes** section with typed notes, color-coded sticky notes, and handwriting or sketch canvases. Support note titles, tags, pinning, autosave, linked tasks or projects, attachments, export, and layout where appropriate. Add clear delete and undo behavior.

Use input that works with touch, mouse, trackpad, and pressure-capable hardware where reported by the OS. On iPhone 14 Pro Max, finger drawing must work without requiring a stylus. Include pen, highlighter, eraser, undo/redo, colors, and a simple zoom/pan interaction. Store editable vector stroke data with notes, with bounded payloads and previews. Export sketches as PNG and printable PDF. Test saving, re-opening, and offline editing on each platform. Preserve both versions or provide explicit resolution when two devices edit the same handwriting document concurrently.

## 7. Alerts, reminders, and alarms

Support one-off and recurring reminders for tasks, milestones, projects, and eligible invoice follow-up. Offer multiple offsets, chosen time and timezone, optional sounds, snooze, dismiss, and opening the relevant item from a notification. Show permission state and upcoming scheduled alerts inside the app. Handle edits, completion, deletion, overdue items, device time changes, DST, sleep/wake, and deduplication across scheduling and sync. Keep sensitive reminder details out of lock-screen previews when privacy mode is active.

- **iPhone:** Schedule local notifications through supported iOS APIs. Where the deployment OS and permission model support a native alarm API, use it for the explicit alarm mode. On other versions, use a clearly identified notification fallback. Do not guarantee delivery through Focus or silent mode.
- **Android:** Use notification channels and the appropriate runtime permissions. Implement exact alarms only where applicable and allowed. Fall back to an inexact reminder and communicate that timing explicitly if exact permission is denied. Restore schedules after reboot and permission changes as the platform allows, and document force-stop or power-management behavior. Use test devices or an emulator plus documented physical-device checks.
- **macOS:** Use native OS-backed scheduling where feasible, including a signed native helper integration if needed. Validate reminder behavior with the window closed, the app quit, and the Mac asleep. Clearly state which modes are supported, and expose actionable fallback behavior where required. A renderer timer alone does not count as a working closed-app reminder.

Model each reminder with a durable ID and delivery state. Make schedule reconciliation idempotent. Locally scheduled reminders must work offline. If remote reminders are implemented, require opt-in and define when they supplement local reminders so users do not get duplicates.

## 8. Invoicing and currencies

Build client records and configurable issuer details. Support manual invoice lines plus conversion of billable time or approved milestones into invoice lines. Track draft, issued, partially paid, paid, overdue, and void. Record payment date, amount, and reference. Prevent duplicate billing of time entries where applicable. Provide preview, PDF export, native sharing or user-initiated sending, print, and CSV export. Use the Fyrway design system and make invoice branding configurable for the user’s own business.

Support **USD, AED, and KES** with clear ISO codes, per-invoice currency, Decimal backend arithmetic, database constraints, and explicit consistent rounding. Use exact decimal strings or minor units on API boundaries. Include quantity, unit rate, discounts, configurable tax, subtotal, total, payment instructions, due date, and balance. Use an atomic per-issuer invoice numbering strategy and idempotency for issue and payment actions. Lock issued invoice financial snapshots and preserve audit history. Never sum mixed currency balances as one amount without an explicit, sourced conversion. Default dashboards should subtotal by currency. Support offline invoice drafts and resolve final numbering on the authority that owns the series before issuing a synced invoice. Document the numbering behavior for local-only workspaces. Do not assume tax rules, mandate an exchange-rate service, or claim any jurisdiction-specific invoice compliance.

## 9. Data, privacy, and sync quality

Design a documented data model with stable UUIDs and explicit workspace ownership for projects, tasks, dependencies, requirements, WBS relations, notes and versions, attachments, reminders, time entries, events, clients, invoices, lines, and payments. Seed synthetic examples covering freelance, thesis, senior project, side project, and personal work. Keep demo data opt-in and deletable.

Use authenticated APIs, object-level access controls, HTTPS in production, rate limits, safe file validation, expiring links for private attachments, environment-managed secrets, and data export/deletion. Protect credentials in transit and at rest. Preserve safe boundaries across Electron IPC and WebView navigation. Redact sensitive contents from logs and crash reports. If you support inviting other users, build and test role enforcement end to end. Keep personal notes and client billing private by default.

Use durable outbox operations with idempotency keys, sync cursors, record versions, explicit conflict responses, and deletion tombstones. Handle reconnects, duplicates, attachments that upload later, failed sync, and concurrent edits. Use one source of authority for irreversible actions such as issuing invoices. Show unsynced changes, retry state, and conflicts visibly. Never silently discard local work after an account change, app update, or network error. Test schema upgrades, rollback or recovery paths, and backup restoration.

## 10. GitHub README and installable releases

Place **Download Fyrway** near the top of the GitHub `README.md`, before developer setup. Include platform, installer, tested OS or requirements, and a direct link where distribution supports it. The table should use the actual repository owner/name and only link to live assets. Standardize these case-sensitive release filenames:

| Platform | Required artifact or install path |
| --- | --- |
| **Android** | `Fyrway-Android.apk`, a universal signed **release APK** for direct download and sideloading. Example URL pattern: `https://github.com/OWNER/REPO/releases/latest/download/Fyrway-Android.apk`. An optional Google Play AAB is a separate artifact. Verify the APK signer and install/update it on an Android device or emulator. |
| **Mac M1 / Apple Silicon** | `Fyrway-macOS-arm64.dmg`, with Developer ID signing, notarization and stapling for direct public distribution. Example pattern: `https://github.com/OWNER/REPO/releases/latest/download/Fyrway-macOS-arm64.dmg`. Verify architecture, signing, Gatekeeper assessment, and installation. |
| **iPhone 14 Pro Max** | Verified **TestFlight** invitation while in beta or a live **App Store** product link when available. Supply Xcode project/build instructions for maintainers while distribution is pending. Do not use a general GitHub IPA link as the consumer install path. |
| **Release details** | Link to `/releases/latest`, release notes, and `SHA256SUMS.txt` for downloadable installers. Include supported platforms and upgrade notes. |

Use GitHub Actions for lint, type checking, tests, build validation, and tag-triggered packaging. Build APK on a supported runner and Mac/iOS with appropriate macOS and Xcode tooling. Use separate protected environments for signing and publishing, keep credentials external, and restrict workflow permissions. Reuse the same Android signing key and app ID across releases intended to update an existing installation. Verify artifact names, checksums and signatures before publishing. After authorized publication, use a separate verification step to resolve all README links, confirm exact asset names, compare checksums, and install the delivered artifacts on target environments. Default release paths must resolve to stable releases, with beta links labeled separately. Do not treat a CI zip artifact as the public APK download.

If repository details, signing keys, Apple team access, production hosting, or release permissions are missing, build and test everything possible, configure the workflows, and state the precise missing inputs and effects. In the README, mark affected download entries **Pending release** until their actual URLs can be verified. Never point to placeholders as working download links. Include install and update steps for Android, Mac, and iPhone, a changelog, an uninstallation/data-export note, setup instructions, screenshots of working screens, the architecture overview, and links to detailed documentation.

## 11. Acceptance tests and execution order

Deliver in tested increments, with all increments required for completion.

1. **Foundation.** Implement the repository architecture, design system, build pipelines, storage, Django API, and navigation. Show reproducible development startup and builds.
2. **Planning.** Create one project of each template type. Use a pasted brief to generate a requirement register, edit the resulting work plan, verify WBS and Gantt consistency, and export both. Show dependency-cycle rejection, baseline comparison, an overdue task, and a WIP policy.
3. **Daily work.** Exercise the Today view, inbox, keyboard and mobile interactions, timers, retrospective, and notes. Create a sticky note and handwriting on both task and project pages, restart, re-open offline, and confirm persistence.
4. **Reminders and sync.** Check alerts while open and closed under each supported platform mode, including permission denial, snooze, edit, completion, timezone change, and Android reboot. Test two-device synchronization, offline edits, duplicate retries, and a real conflict. Document hardware-only cases if hardware is unavailable.
5. **Billing.** Issue or exercise the supported issuing flow for separate USD, AED, and KES invoices. Verify rounding, partial payment, overdue state, PDF, anti-duplication, and rejection of personal project billing. Test concurrent invoice issuance and retry behavior.
6. **Release.** Run automated checks in CI. Produce build artifacts, check install behavior on the Mac M1 target, an iPhone 14 Pro Max or equivalent test configuration, and Android. Record which checks used real devices, simulators, emulators, or build validation only. Verify downloads after an authorized release.

Provide unit tests for scheduling and critical paths, recurrence and timezone handling, reminder reconciliation, permissions, currency arithmetic, invoice state transitions, and sync replay. Add API integration tests and UI end-to-end tests for the acceptance workflows. Test responsive layout, light and dark themes, keyboard access, VoiceOver and TalkBack paths, dynamic text sizes, readable contrast, and alternatives to color alone. Handle loading, empty, offline, blocked, and error states. Use project-appropriate performance targets and verify that large projects remain usable, including on the iPhone and Android layouts.

## 12. Hand-off and completion report

Hand off the complete repository, reproducible setup, dev/prod configuration examples, migration and backup guidance, OpenAPI documentation, test results, native build and signing instructions, release workflow and notes, and verified installers or an explicit blocked status per platform. Include a simple feature-to-evidence checklist referencing commits, test names, release artifacts, or documented manual checks. Report actual download URLs only after verifying them. State outstanding credentials, approvals, device-only testing, or publication tasks plainly. Summarize what is implemented and verified, and distinguish it from work that could only be configured.

Use official references for version, platform, and distribution decisions:

- [Angular 20 compatibility](https://angular.dev/reference/versions) and [Angular release support](https://angular.dev/reference/releases)
- [Django LTS and Python compatibility](https://docs.djangoproject.com/en/5.2/releases/5.2/)
- [Capacitor environment setup](https://capacitorjs.com/docs/getting-started/environment-setup) and [local notifications](https://capacitorjs.com/docs/apis/local-notifications)
- [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)
- [Android alarm scheduling](https://developer.android.com/develop/background-work/services/alarms) and [app signing](https://developer.android.com/studio/publish/app-signing)
- [Apple local notifications](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app), [app distribution](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases), and [Mac notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
- [GitHub release links](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)
- [IT Revolution’s Three Ways reference](https://images.itrevolution.com/documents/DevOps_Handbook_Intro_Part1_Part2.pdf)
