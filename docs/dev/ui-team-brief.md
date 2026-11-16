# Fyrway UI team brief (shared by all feature agents)

Repo: /Users/josephmbote/Desktop/Projects/Fyrway. Client: `client/` (Angular 20.3, zoneless, standalone, strict templates).
Read: `docs/build-brief.md` (product brief), `docs/architecture.md`, `client/src/app/core/model/types.ts` (data contract),
the brand guidelines summary below, and the existing shell (`client/src/app/app.*`, `client/src/styles.scss`).

## Rules
- **Only edit files you own** (listed in your prompt). Other agents edit other feature folders concurrently. Never edit
  `core/model/types.ts`, `core/data/*`, `app.*`, `styles.scss`, `core/domain/*` (domain agents own it). If you need a contract
  change, note it in your final report instead. Don't `npm install`. Don't git commit.
- If `npx ng build --configuration development` fails because of a file you don't own (someone mid-edit), wait 1–2 minutes
  and retry; don't touch it. Your final state must compile with zero errors in your files.
- Angular 20 style: standalone components, `ChangeDetectionStrategy.OnPush`, `signal`/`computed`/`effect`, `input()`/`output()`/
  `model()`, built-in control flow (`@if`, `@for` with `track`, `@switch`), lazy routes, `inject()`. Use **typed reactive forms**
  (`FormBuilder.nonNullable`) for create/edit forms; `FormsModule` `ngModel` is fine for small inline edits. No NgModules.
  Selector prefix `fy-`. Prefer `templateUrl`/`styleUrl` for big components; keep component styles < 12 kB.
- Router uses hash location; route params bind to `input()`s (`withComponentInputBinding`). Use `routerLink`.
- **Design**: use the global classes in `styles.scss` (`page`, `page-header`, `card`, `btn primary|ghost|danger|sm|icon`, `input`,
  `select`, `textarea`, `field`, `chip planned|in-progress|due-soon|blocked|done|overdue`, `tabs`, `table-wrap`/`table`, `list`/
  `list-item`, `banner info|danger|success`, `kpi`, `progress`, `grid-2/3/auto`, `row`, `stack`, `muted`, `mono`, `eyebrow`,
  `empty`) and tokens (`var(--fyr-*)`) only — they switch light/dark automatically. No hard-coded colors except the brand
  palette (Ink #211725, Cream #FFF7EF, Ember #FF755F, Glow #FFC475, Brick #9F342E, Aubergine #322337) in data-viz.
  Brand voice: sentence case, clear verbs, specific dates ("Literature review is due tomorrow at 10:00 AM.", "Blocked until
  dataset access is approved.", "Review 2 requirements with missing details.", "Invoice FYR-004 is due on 24 November."),
  ISO currency code with every amount ("USD 1,250.00"), monospace (`mono`) for identifiers, times and amounts.
- **Accessibility**: every control labelled; color never the only signal (chips have text); keyboard reachable; visible focus;
  dialogs use native `<dialog>`/ConfirmService; **non-drag alternatives** for any drag interaction (move up/down buttons,
  status selects); `aria-live` via ToastService; touch targets ≥ 44px on touch; works at 430×932 (iPhone 14 Pro Max) and
  with 200% text zoom; tables get an accessible alternative where charts are used.
- **States**: handle loading (store not ready is handled by shell), empty (`fy-empty`), blocked, error, and offline states.
- Large projects must stay usable: avoid O(n²) in templates; precompute with `computed`; `track` by id.

## Core APIs you use

### StoreService (`core/data/store.service.ts`) — inject it
- `list(entity)` → `Signal<T[]>` live records of the active workspace (not deleted). `trash(entity)` → deleted ones.
- `get(entity, id)` → record or undefined (reactive when called inside computed/template).
- `create(entity, data)` → record (fills id, workspaceId, timestamps, version). Use defaults from `core/data/defaults.ts`:
  `taskDefaults(projectId)`, `projectDefaults(type)`, `defaultSettings()`, `PROJECT_TYPE_LABELS`, `PROJECT_COLORS`.
- `update(entity, id, patch)`; `remove(entity, id)` (soft → Trash); `restore`; `purge`.
- `transaction(() => {...})` — atomic multi-record write. `logEvent(entityType, id, type, {from,to,message,meta,projectId})`.
- `workspace()` signal (active Workspace incl. `settings`, `issuer`, `mode`), `activeWorkspaceId()`, `pendingOps()`, `ready()`.
- Side effects already handled by the store: task status change → `startedAt`/`completedAt`/progress + `status_changed`
  event; blocked toggle → `blockedSince` + `blocked`/`unblocked` event; feedback requested/resolved events; date change →
  `rescheduled` event; approved requirement edited → `reviewStatus: 'changed'` + `requirement_changed` event; create/delete/
  restore events for main entities. Flow metrics are computed from these events.
- Undo pattern: `store.remove(...)` then `toast.success('Moved to Trash.', {label: 'Undo', run: () => store.restore(...)})`.

### Platform (`core/platform/platform.ts`) — `inject(PLATFORM)`
`files.save(name, mime, bytes|string)`, `files.pick(accept[])`, `files.print(html, title)`, `files.share?`, `notifications.*`
(permission, requestPermission, capabilities, schedule, cancel, pending, onAction), `secure.get/set/remove`, `kind`, `apiBaseUrl()`.

### Shared UI (`shared/ui`, `shared/util`)
`<fy-icon name size label>` (names in icon.component.ts), `<fy-status-chip [task]>`, `<fy-empty icon title message>`,
`<fy-activity [entityId] [projectId]>`, `ToastService.success/error/show`, `ConfirmService.confirm(title, msg, {danger, confirmLabel})`
and `.prompt(title, label, {value})`; format utils `localToday, addDaysISO, daysBetween, formatDue, formatDate, formatDateTime,
relativeTime, formatMinutes, STATUS_LABELS, PRIORITY_LABELS, PRIORITY_RANK, TYPE_LABELS`. `CommandsService` (quick add, search).
You may add shared presentational components **inside your own feature folder** and export them.

### Cross-feature embeddable components (contract — keep selector/class/inputs; owner replaces the placeholder)
| Component | File | Owner |
| --- | --- | --- |
| `<fy-notebook [projectId] [taskId]>` NotebookComponent | `features/notes/notebook.component.ts` | Daily-work team |
| `<fy-task-views [projectId] [view]>` TaskViewsComponent (list/board/calendar) | `features/tasks/task-views.component.ts` | Daily-work team |
| `<fy-reminder-editor [targetType] [targetId]>` ReminderEditorComponent | `features/reminders/reminder-editor.component.ts` | Daily-work team |
| `<fy-time-log [projectId] [taskId]>` TimeLogComponent (timer + manual + corrections) | `features/tasks/time-log.component.ts` | Daily-work team |
| `<fy-project-billing [projectId]>` ProjectBillingComponent | `features/invoices/project-billing.component.ts` | Billing team |

### Domain logic (`core/domain/`, being written concurrently by two domain agents)
Barrels: `core/domain/planning.ts` (dates, schedule, wbs, requirements, importers, templates, baseline, health, flow, capacity,
task-rules) and `core/domain/operations.ts` (money, invoice, recurrence, reminders, sync, search, csv, export, ai). **Import from
these modules; never re-implement domain rules in components.** Read the actual files for exact signatures; if a function you
need is not there yet, write your component against the documented API below and re-check before you finish.

Planning: `WorkCalendar`, `addWorkingDays`, `workingDaysBetween`, `todayISO`; `validateDependency(dep, tasks, existing)`,
`findCycle`, `scheduleProject(tasks, deps, cal, {projectStart, today})` → `{tasks: per-task early/late/float/critical,
criticalPath, conflicts, sufficient, insufficientReasons}`, `proposeReschedule(...)` → `RescheduleChange[]`;
`buildWbsTree(projectId, nodes, tasks)` → `WbsTreeNode[]` (code, progress roll-up, missing), `flattenWbs`, `reorderSibling`,
`generateWbsProposal({project, requirements, nodes, tasks, template?, links?})`, `wbsCsv`; `extractRequirements(text, {source,
startIndex})`, `nextRequirementRef`, `reviewRequirements(reqs, links, tasks, {traceabilityExpected})`, `summarizeReview`,
`traceabilityRows`; `importDocument(name, bytes)`, `configurePdfWorker(url)` (use `assets/pdfjs/pdf.worker.min.mjs`);
`BUILT_IN_TEMPLATES`, `instantiateTemplate(tpl, ctx)`, `addPhase/removePhase/movePhase`, `templateFromProject`;
`captureBaseline`, `compareToBaseline`; `projectHealth`; `checkWip`, `rankNextWork`, `detectConstraints`, `computeFlowMetrics`;
`weeklyWorkload`, `estimateVsActual`; `applyStatusChange`, `isOverdue`, `isDueSoon`, `nextRecurringInstance`.

Operations: `parseDecimal`, `toDecimalString`, `formatMoney(amount, currency)`, `sumByCurrency`, `computeInvoiceTotals(lines,
invoice, payments)`, `lineAmount`; `canPerform`, `effectiveStatus`, `issueLocally`, `recordPayment`, `canBillProject`,
`buildLinesFromTime`, `buildLinesFromMilestones`, `invoicesCsv`; `nextOccurrence`; `buildReminders`, `computeNextFire`,
`snoozeReminder`, `dismissReminder`, `reconcileReminders`, `onTargetChanged`, `remindersDueForInApp`; sync engine
(`enqueueOp`, `applyPushResults`, `applyPull`, `resolveConflict`, `resolveNoteConflict`, `backoffMs`, fake server in
`sync.fake-server.ts`); `SearchIndex`, `docsFromRecords`; `toCsv`; `invoicePdf`, `invoiceHtml`, `tablePdf`, `ganttPdf`,
`imagePdf`; `buildSuggestionDiff`, `applyApprovedSuggestions`.

## Testing
- Playwright e2e in `client/e2e/<your-area>*.spec.ts` (config: `client/playwright.config.ts`, helper `e2e/helpers.ts`
  `openApp(page, route)`). A dev server is usually running on :4300 (`reuseExistingServer`). Each test = fresh empty DB, so
  create data through the UI (that is the point: exercise features through the normal UI). Tag tests that should also run
  at the iPhone 14 Pro Max viewport with `@mobile` in the title. Run: `cd client && npx playwright test e2e/<file> --project=desktop`.
- Use role/label locators (also validates accessibility). Persist checks: `await page.reload()` then assert data is still there.
- Pure logic you add inside your feature (e.g. view-model mappers) can get Vitest specs (`*.spec.ts`, Node env, no DOM).
