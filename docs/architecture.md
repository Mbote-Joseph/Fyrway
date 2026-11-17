# Fyrway architecture

Fyrway is local-first. The Angular 20 client owns a complete on-device SQLite database and works with
no account. Signing in and enabling sync for a workspace is opt-in. The Django server is the sync hub
and the **authority for irreversible actions** (invoice numbering/issuing, payments) in synced workspaces.

```
┌──────────── client/ (Angular 20, shared UI) ─────────────┐
│ features/*  (Today, Inbox, Projects, Calendar, Notes,    │
│             Clients, Invoices, Reports, Settings)        │
│ core/domain  pure, unit-tested planning/billing rules    │
│ core/data    StoreService (signals) + SQLite + outbox    │
│ core/platform PlatformBridge (typed OS seam)             │
└───────┬───────────────┬─────────────────┬────────────────┘
        │web (sql.js)   │electron         │capacitor
        │dev + e2e      │desktop/ main    │client/ios, client/android
        │               │node:sqlite,     │native SQLite, local
        │               │safeStorage,     │notifications, Keychain/
        │               │Swift reminder   │Keystore, AlarmKit bridge
        │               │helper           │
        └───────────────┴──── HTTPS (opt-in sync) ──────────┐
                                                            ▼
                         server/ Django 5.2 LTS + DRF + PostgreSQL
                         accounts · workspaces · sync · billing · reminders(jobs) · reporting
```

## Repository layout

| Path | Purpose |
| --- | --- |
| `client/` | Angular 20 app, Capacitor config, native `ios/` and `android/` projects, Vitest unit tests, Playwright e2e |
| `desktop/` | Electron main/preload, IPC validation, SQLite, Mac reminder helper (Swift), electron-builder config |
| `server/` | Django project (`fyrway`), apps per bounded domain, migrations, tests, Docker/compose |
| `brand/` | Adopted Fyrway brand kit (logos, tokens, icons, templates) |
| `docs/` | Architecture, data model, sync, scheduling rules, metrics, reminders, billing, release |

## Data model

The canonical record shapes are in `client/src/app/core/model/types.ts`. Every record has:

- `id` — UUID v4, generated on the creating device, stable forever.
- `workspaceId` — explicit ownership. All access control and sync is per workspace.
- `version` — server-assigned monotonically increasing version (0 = never acknowledged).
- `createdAt`/`updatedAt` — ISO UTC; `deletedAt` — tombstone (soft delete → Trash).

Entity types (`EntityType`): workspace, client, project, wbs_node, task, dependency, inbox_item,
requirement, trace_link, import_source, baseline, note, attachment, reminder, time_entry, event,
change_request, risk, issue, retrospective, decision, lesson, experiment, skill, learning_objective,
project_template, invoice, invoice_line, payment.

### Clients, tasks and billing

- **Every task belongs to a client** (`Task.clientId`). A `Client` has `kind: 'individual' | 'group' | 'self'`
  (records without a kind are individuals), an optional `hourlyRate` and, for groups (organisations, teams),
  `members: Contact[]`.
- **"Me (personal)"** is the built-in `kind: 'self'` client of each workspace, for your own work (thesis,
  personal, side work nobody pays for). Its id is deterministic — UUID v5 of the lowercase workspace id in
  the namespace `5f1c0a3e-7b2d-4c8e-9a41-2d6f0e9b7c15` (`selfClientId()` in `core/data/defaults.ts`,
  `billing/self_client.py` on the server) — so synced devices never create two. It always exists, cannot be
  deleted or archived, is never billable and is never an invoice recipient.
- **Projects keep their name** and can hold tasks for many clients. `Project.clientId` is only the
  project's *default* client for new tasks. Default client for a new task: the project's default client,
  else "Me" for personal/thesis/senior/side projects, else none (the UI requires a choice).
- **Billable** = `task.billable` AND the task's client is not `self` AND the project is not `personal` AND
  `project.billingEnabled` (`isTaskBillable` in `core/domain/task-billing.ts`). Invoices are per client and
  may span projects; a task line's rate is the client's `hourlyRate`, else the project's rate when the
  project currency equals the invoice currency, else 0 (editable). `invoice.projectId` is set only when all
  task lines come from one project. Time and milestone lines stay project-based.
- **Migration** (`StoreService.ensureClientModel`, idempotent; run after load, when a workspace is opened,
  after a sync pull, after an import or data reset): creates the self client if missing, gives clients
  without a kind `individual`, and backfills each task without `clientId` to its project's client, else
  "Me". These writes are deterministic on every device, so they stay local (no outbox ops, no conflicts);
  the next real edit syncs the full record. `store.create('task')` fills a missing client the same way.
- **Server rules**: `task.clientId` is `uuid?`; `client.kind` enum, `hourlyRate` decimal?, `members` list?;
  invoice drafts addressed to the self client, tombstones/archiving/rates/kind changes of the self client,
  and `kind: 'self'` on any other id are rejected; the issue command refuses a self client
  (`self_client_billing`).

### Phones, payment methods and payments

- Phone numbers are stored in international form (`+254712345678`, `core/domain/phone.ts`) and entered with a
  country-code picker (default: last used on this device, else the device region, else the workspace currency).
  A client's phone is required (email optional); group members have a name and phone. Numbers open WhatsApp
  (`https://wa.me/<digits>`), and search matches `+254 712…`, `254712…`, `0712…` and `712…`.
- Saved payment methods live in `issuer.paymentMethods` (label + details, "add to new invoices"). An invoice keeps
  copies in `invoice.paymentMethods` and an optional contact person in `invoice.attention`; both are printed under
  "How to pay" / "Bill to" and are locked once issued (server `IMMUTABLE_AFTER_ISSUE`).
- "Mark as paid" records the remaining balance as one payment on the chosen date (not in the future) with the
  method and reference. Invoice totals are indexed for search by amount (`1500`, `1,500.00`, `KES 1,500`).

### Typed notes (rich text)

- `Note.bodyHtml` holds the formatted body of a typed note; `Note.body` keeps a plain-text copy for search,
  excerpts, sticky notes and older clients. Older plain notes are converted once on open (`plainToRichHtml`).
- The editor is TipTap (`shared/ui/rich-text-editor.component.ts`): paragraph style, font (Default, Serif,
  Monospace, Handwriting — system fonts, offline), size (12–36 px), bold/italic/underline/strike/code, text
  colour and highlight, bulleted/numbered/check lists, alignment, quote, code block, divider, links, undo/redo.
- Safety: stored and pasted HTML pass a whitelist sanitiser (`sanitizeRichHtml`) and then the editor schema.
  Only palette fonts/sizes/colours, alignment and `http(s)`/`mailto` links survive; scripts, event handlers,
  images and foreign styles are dropped. Colours are stored as theme tokens (`var(--fyr-note-red)`) so text
  stays readable in light and dark themes.
- Export: Markdown (GFM task lists, `~~strike~~`, `==highlight==`) and a styled PDF (fonts, sizes, colours,
  highlights, lists, quotes, code, links) from `core/domain/rich-text.ts` + `export.ts`.

### Skills and learning objectives

- `skill`: name, category, `level`/`targetLevel` 0–5 (Dreyfus: novice → expert), optional target date,
  status (active, paused, achieved), and an embedded practice `log` (date, minutes, note, optional objective,
  level changes). Reaching the target marks it achieved.
- `learning_objective`: "I will be able to…", why it matters, status, linked skills, optional project and
  target date, success criteria (checklist), resources (`http(s)` links only, also enforced by the server),
  reflection, and practice tasks. Practice tasks go to the objective's project, else a personal
  "Learning & growth" project for "Me (personal)", due on the target date.
- Rules (`core/domain/learning.ts`): progress from criteria, due states, practice streak, weekly minutes.
  Both are searchable (⌘K) and sync like other records.

### Client storage (SQLite, schema-versioned migrations in `core/data/migrations.ts`)

```sql
records(entity, id, workspace_id, version, updated_at, deleted, data JSON, PRIMARY KEY(entity,id))
outbox(op_id PK, entity, id, workspace_id, base_version, data, deleted, created_at, attempts, last_error, state)
conflicts(entity, id, local, server, server_version, detected_at, PRIMARY KEY(entity,id))
kv(key PK, value)            -- device id, sync cursors, preferences
blobs(key PK, mime, size, data BLOB)  -- attachment bytes and sketch exports
```

### Server storage (PostgreSQL)

- `accounts`: Django `User`, `AuthToken` (only SHA-256 hash stored, expiry, device label).
- `workspaces`: `Workspace` (uuid, owner), `Membership` (role: owner/editor/viewer).
- `sync`: `SyncRecord(entity, id, workspace, version, data JSONB, deleted, updated_at, seq BIGSERIAL-like)`,
  `AppliedOp(op_id PK, workspace, result JSONB)` for idempotency, per-entity schema validators.
- `billing`: relational, Decimal-backed `Client`, `Invoice`, `InvoiceLine`, `Payment`, `InvoiceSeries`
  (per-issuer atomic counter), `IdempotencyKey`. Billing entities pushed through sync are validated and
  projected into these tables; issue/payment are command endpoints.
- `attachments`: `StoredFile` with sha256, size, mime allow-list, signed expiring download links.
- `jobs`: durable DB-backed job queue (`Job` with attempts, run_after, locked via `SELECT … FOR UPDATE SKIP LOCKED`),
  run by `python manage.py run_worker`. Used for overdue invoice marking, export bundles, purge of tombstones.

## Sync protocol (v1)

All endpoints require `Authorization: Token <token>` and HTTPS in production.

### Push — `POST /api/sync/push`

```json
{ "deviceId": "uuid", "workspaceId": "uuid",
  "ops": [ { "opId": "uuid", "entity": "task", "id": "uuid", "baseVersion": 3,
             "data": { …full record… }, "deleted": false } ] }
```

Per op, in one DB transaction per op:

1. `opId` already in `AppliedOp` → return the stored result with `status: "duplicate"` (idempotent retries).
2. Validate entity type, `data.id == id`, `data.workspaceId == workspaceId`, membership role ≥ editor,
   and per-entity rules (see below). Failure → `status: "rejected"`, `error` message.
3. Load current server record. If it exists and `baseVersion != server.version` → `status: "conflict"`,
   include `server: {data, version, deleted}`. (New record with baseVersion 0 and no server row → apply.)
4. Apply: `version = server.version + 1` (or 1), assign new `seq`, store. Return `status: "applied", version`.

Response: `{ "results": [PushResult…], "cursor": <latest seq> }`.

Entity rules enforced server-side:
- `dependency`: predecessor and successor must exist in the **same workspace and project**; must not create a cycle → reject.
- `project`: `type == "personal"` ⇒ `billingEnabled` must be false.
- `invoice`: cannot be created/updated to non-draft through push; issued invoices' financial fields are
  immutable (use command endpoints). Invoices for personal projects are rejected.
- `invoice_line`/`payment`: payments only via command endpoint; lines only on draft invoices.
- `workspace`: id must match an existing workspace the user can edit.

### Pull — `GET /api/sync/pull?workspaceId=<uuid>&cursor=<seq>&limit=500`

Returns records with `seq > cursor` ordered by seq:
`{ "records": [ {entity,id,workspaceId,version,deleted,data,seq} ], "cursor": <last seq>, "more": bool }`.
Tombstones (`deleted: true`) are included so deletions propagate.

### Client sync loop

1. Every local mutation in a synced workspace appends an `outbox` op (idempotency key = `opId`).
   Multiple edits to the same record are coalesced into the latest pending op.
2. Push pending ops in order; on `applied`/`duplicate` → set record.version and delete the op.
   On `conflict` → store in `conflicts` and surface in Settings → Sync (choose *keep mine* or *use server*).
   Notes with sketches never lose data: the server version is kept and the local copy is saved as a new
   note with `conflictOf`. On network error → op stays, `attempts++`, exponential backoff, visible retry state.
3. Pull from the stored cursor; apply records whose version is newer than local unless a local pending op
   exists for that record (then it becomes a conflict).
4. Signing out or switching accounts never drops unsynced local data; the workspace stays on device.

## Invoices: numbering and authority

- **Local-only workspace**: the device is the series authority. Number = `{prefix}-{seq:04d}` from
  `workspace.localInvoiceSeq`, incremented atomically in the same SQLite transaction that locks the
  snapshot. Numbers are unique per device-workspace. Enabling sync later keeps issued numbers; the server
  series is initialised past the highest existing number for that prefix.
- **Synced workspace**: `POST /api/invoices/{id}/issue` with `Idempotency-Key` header. The server locks the
  issuer's `InvoiceSeries` row (`SELECT … FOR UPDATE`), assigns the next number, snapshots issuer, client,
  lines and totals, and marks the invoice issued — all in one transaction. Repeating the same key returns
  the same result. Offline, the client marks `issuePending` and queues the command; the draft stays editable
  only until the command is sent.
- Payments: `POST /api/invoices/{id}/payments` with `Idempotency-Key`. Amount must be > 0 and ≤ balance.
- Status: draft → issued → partially_paid → paid; issued/partially_paid → void (no payments). `overdue` is
  derived when `dueDate < today` and balance > 0.
- Arithmetic: Python `Decimal` with `ROUND_HALF_UP` to 2 places (all supported currencies USD, AED, KES use
  2 minor digits). Line amount = round(qty × rate × (1 − lineDiscount%)). Subtotal = Σ lines.
  Discount = round(subtotal × discount%). Tax = round((subtotal − discount) × tax%). Total = taxable + tax.
  The client uses integer minor units with the identical rule; both are tested against the same fixtures.

## Security boundaries

- Electron: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`;
  the app loads only the bundled client via a custom `app://` protocol; navigation and `window.open`
  to other origins are denied (external http(s) links open in the system browser after validation).
  Preload exposes a frozen `window.fyrway` API; every IPC channel validates sender frame origin and
  argument schema in main.
- Capacitor: WebView serves only bundled assets; `allowNavigation` is empty; tokens in Keychain/Keystore.
- Server: object-level permissions on workspace membership, throttling, HTTPS-only cookies/HSTS in prod,
  redacted logging, file validation (size + MIME allow-list + sha256), expiring signed attachment URLs.
