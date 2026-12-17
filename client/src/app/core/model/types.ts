/**
 * Fyrway shared data contract.
 *
 * Every persisted record has a stable UUID, explicit workspace ownership and a
 * sync version. Dates without a time are `YYYY-MM-DD` (local calendar dates).
 * Instants are ISO-8601 UTC strings. Money crosses boundaries as exact decimal
 * strings (e.g. "1250.00"); arithmetic happens in integer minor units.
 *
 * The Django server mirrors these shapes (snake_case on the wire is NOT used:
 * the sync API carries these camelCase documents verbatim inside `data`).
 */

export type UUID = string;
/** `YYYY-MM-DD` */
export type ISODate = string;
/** ISO-8601 instant, UTC, e.g. 2026-11-16T10:00:00.000Z */
export type ISODateTime = string;
/** Exact decimal string, e.g. "1250.00", "0.075" */
export type DecimalString = string;

export interface BaseRecord {
  id: UUID;
  workspaceId: UUID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Server-assigned version. 0 = never acknowledged by a server. */
  version: number;
  /** Soft-delete tombstone. Trash = deletedAt set; purge removes locally after sync. */
  deletedAt?: ISODateTime | null;
}

// ---------------------------------------------------------------- workspace

export interface IssuerDetails {
  businessName: string;
  contactName?: string;
  email?: string;
  phone?: string;
  address?: string;
  taxId?: string;
  paymentInstructions?: string;
  /** Invoice number prefix, e.g. "FYR" -> FYR-0001 */
  invoicePrefix: string;
  logoDataUrl?: string;
  accentColor?: string;
  defaultCurrency: CurrencyCode;
  defaultTaxRate?: DecimalString;
  defaultTaxLabel?: string;
  defaultPaymentTermsDays: number;
  /** Saved ways to get paid (M-Pesa, bank, PayPal…), chosen per invoice. */
  paymentMethods?: PaymentMethod[];
  /** WhatsApp buttons and message templates (optional; nothing is sent automatically). */
  whatsapp?: { enabled?: boolean; invoiceTemplate?: string; reminderTemplate?: string; receiptTemplate?: string; quoteTemplate?: string };
}

export interface PaymentMethod {
  id: UUID;
  /** e.g. "M-Pesa Paybill", "Bank transfer (USD)" */
  label: string;
  /** What the client needs: paybill and account, IBAN and SWIFT, PayPal e-mail… */
  details: string;
  /** Pre-selected on new invoices. */
  isDefault?: boolean;
}

/** What a payment's receipt says, when changed from the defaults. */
export interface ReceiptOverride {
  /** Name shown as "Received from" (default: contact person, else the client). */
  receivedFrom?: string;
  /** Project line; "" hides it (default: the invoice's project). */
  project?: string;
  note?: string;
}

/** Person an invoice is addressed to ("Attention"), copied from the client's contacts. */
export interface InvoiceContact {
  name: string;
  role?: string;
  phone?: string;
  email?: string;
}

/** How often something repeats in Settings → Reminders and Settings → Data. */
export type NudgeFrequency = 'daily' | 'working_days' | 'weekly';

/** Automatic reminders and backups (optional; see `automationSettings()` for the defaults). */
export interface AutomationSettings {
  /** Finished work that is not on an invoice yet. */
  uninvoiced: { enabled: boolean; time: string; frequency: NudgeFrequency };
  /** Morning plan: overdue, due today. */
  morning: { enabled: boolean; time: string; frequency: NudgeFrequency };
  /** End of day: bring the task list up to date. */
  evening: { enabled: boolean; time: string; frequency: NudgeFrequency };
  /** Your own WhatsApp number (+254…), for messages and backups to yourself. */
  phone: string;
  /** The server sends the morning plan by email / WhatsApp (synced workspaces). */
  digestEmail: boolean;
  digestWhatsapp: boolean;
  /** Regular database backups: sent by the server, and a nudge when one is overdue. */
  backup: { enabled: boolean; frequency: 'daily' | 'weekly'; time: string; email: boolean; whatsapp: boolean };
  /** Ring again every N minutes until opened, snoozed or stopped (0 = ring once). */
  repeatMinutes: number;
}

export interface WorkspaceSettings {
  /** 0=Sun..6=Sat */
  workingDays: number[];
  holidays: ISODate[];
  weeklyCapacityHours: number;
  /** Max items in progress across the workspace (0 = off). */
  wipLimit: number;
  /** Per-status WIP limits, e.g. { in_progress: 3, in_review: 2 } */
  statusWipLimits: Partial<Record<TaskStatus, number>>;
  /** Days after which an open item is considered aging. */
  agingThresholdDays: number;
  timezone: string;
  privacyMode: boolean;
  traceabilityExpected: boolean;
  /** Missing until changed in Settings. */
  automation?: Partial<AutomationSettings>;
  /** Task counts start here: a preset (`CountPreset`) or a date. Missing = last 7 days. */
  taskCountFrom?: string;
  /** Currency for combined totals ("about KES 1.2M across all currencies"). Missing = the invoice default currency. */
  baseCurrency?: CurrencyCode;
  /** How much one unit of each currency is worth in the base currency, e.g. { USD: "129.50" } with base KES. */
  exchangeRates?: Partial<Record<CurrencyCode, DecimalString>>;
}

export interface Workspace extends BaseRecord {
  name: string;
  /** local = never synced; synced = sync enabled for this workspace */
  mode: 'local' | 'synced';
  issuer: IssuerDetails;
  settings: WorkspaceSettings;
  /** Local-only invoice numbering counter (used only when mode === 'local'). */
  localInvoiceSeq: number;
  demo?: boolean;
}

// ---------------------------------------------------------------- clients

/**
 * Who the work is for. Every task belongs to exactly one client.
 * - individual: a person you work for.
 * - group: an organisation/team; `members` lists its contacts.
 * - self: the built-in "Me (personal)" client of a workspace (own work: thesis,
 *   personal, side work nobody pays for). Exactly one per workspace, with the
 *   deterministic id `selfClientId(workspaceId)`; never billable, never an
 *   invoice recipient, cannot be deleted or archived.
 */
export type ClientKind = 'individual' | 'group' | 'self';

export interface Client extends BaseRecord {
  name: string;
  /** Missing on records created before client kinds existed → 'individual'. */
  kind?: ClientKind;
  email?: string;
  phone?: string;
  address?: string;
  taxId?: string;
  defaultCurrency: CurrencyCode;
  /** Client hourly rate; takes precedence over the project rate on invoices. */
  hourlyRate?: DecimalString | null;
  /** Member contacts of a group client. */
  members?: Contact[];
  notes?: string;
  archivedAt?: ISODateTime | null;
}

// ---------------------------------------------------------------- projects

export type ProjectType = 'freelance' | 'thesis' | 'senior' | 'side' | 'personal';
export type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'archived';

export interface Contact {
  id: UUID;
  name: string;
  role?: string;
  /** International form, e.g. "+254712345678". Required for new contacts. */
  phone?: string;
  email?: string;
}

export interface CustomField {
  key: string;
  label: string;
  value: string;
}

export interface Project extends BaseRecord {
  name: string;
  type: ProjectType;
  status: ProjectStatus;
  /** Default client for new tasks (optional). A project can hold tasks of many clients. */
  clientId?: UUID | null;
  /** Never true for personal projects (enforced client + server). */
  billingEnabled: boolean;
  currency: CurrencyCode;
  hourlyRate?: DecimalString | null;
  color: string;
  objective: string;
  scope: string;
  outOfScope?: string;
  reviewCriteria: string;
  owners: string[];
  contacts: Contact[];
  plannedStart?: ISODate | null;
  plannedEnd?: ISODate | null;
  actualStart?: ISODate | null;
  actualEnd?: ISODate | null;
  /** Per-project WIP limit for in_progress tasks (0 = workspace default). */
  wipLimit: number;
  /** Planned hours for the whole project (null/missing = no hours budget). */
  budgetHours?: number | null;
  /** Planned cost/fee in the project currency: time at the hourly rate plus expenses (null/missing = none). */
  budgetAmount?: DecimalString | null;
  tags: string[];
  customFields: CustomField[];
  templateId?: string | null;
  archivedAt?: ISODateTime | null;
  /** Previous archived status, restored on unarchive. */
  statusBeforeArchive?: ProjectStatus | null;
  demo?: boolean;
}

// ---------------------------------------------------------------- WBS

export type WbsKind = 'phase' | 'deliverable' | 'work_package';

/**
 * WBS hierarchy: project -> phase|deliverable -> work_package -> task.
 * Outline codes (1.2.3) are computed from `order` among siblings.
 */
export interface WbsNode extends BaseRecord {
  projectId: UUID;
  parentId?: UUID | null;
  kind: WbsKind;
  title: string;
  description?: string;
  order: number;
  /** Milestone marker for phases/deliverables. */
  milestone: boolean;
  milestoneDate?: ISODate | null;
  /** Approved milestone may be invoiced. */
  approved: boolean;
  approvedAt?: ISODateTime | null;
  /** Edited/approved by the user -> regeneration must not overwrite. */
  locked: boolean;
  /** 'generated' nodes came from the WBS generator. */
  origin: 'manual' | 'template' | 'generated' | 'ai_suggested';
  /** Labels missing info in generated drafts, e.g. ['dates','estimate']. */
  missing?: string[];
  /** Billing amount for milestone invoicing. */
  billingAmount?: DecimalString | null;
  /** Invoice line that billed this milestone (anti-duplicate). */
  invoiceLineId?: UUID | null;
}

// ---------------------------------------------------------------- tasks

export type TaskStatus = 'backlog' | 'ready' | 'in_progress' | 'in_review' | 'done' | 'cancelled';
export const TASK_STATUSES: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done', 'cancelled'];
export type Priority = 'urgent' | 'high' | 'medium' | 'low';
export type WorkType = 'planned' | 'unplanned';
export type DateCommitment = 'tentative' | 'committed';
export type ScheduleConstraint = 'asap' | 'start_no_earlier_than' | 'finish_no_later_than' | 'fixed';

export interface ChecklistItem {
  id: UUID;
  text: string;
  done: boolean;
}

export interface RecurrenceRule {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  /** For weekly: 0=Sun..6=Sat */
  byWeekday?: number[];
  /** For monthly: day of month 1..31 (clamped to month end). */
  byMonthDay?: number;
  until?: ISODate | null;
  count?: number | null;
}

export interface Task extends BaseRecord {
  projectId: UUID;
  /**
   * The client this task is for (required by the UI and by store-level task creation;
   * older records are backfilled to the project's default client, else the self client).
   */
  clientId?: UUID | null;
  wbsNodeId?: UUID | null;
  parentTaskId?: UUID | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  workType: WorkType;
  assignee?: string | null;
  startDate?: ISODate | null;
  dueDate?: ISODate | null;
  /** Optional local due time HH:mm */
  dueTime?: string | null;
  /** Duration in working days used for scheduling (>=0, 0 = milestone). */
  durationDays?: number | null;
  estimateMinutes?: number | null;
  constraint: ScheduleConstraint;
  constraintDate?: ISODate | null;
  commitment: DateCommitment;
  milestone: boolean;
  blocked: boolean;
  blockedReason?: string | null;
  blockedSince?: ISODateTime | null;
  /** Owner of the blocker / who we wait on. */
  blockedBy?: string | null;
  checklist: ChecklistItem[];
  /** Acceptance criteria checklist. */
  acceptance: ChecklistItem[];
  tags: string[];
  recurrence?: RecurrenceRule | null;
  /** For recurring series: id of the template task generating instances. */
  recurrenceSourceId?: UUID | null;
  progress: number; // 0..100 manual progress (done => 100)
  order: number; // board/list order within status
  /** Next action note displayed next to the work. */
  nextAction?: string | null;
  reviewNotes?: string | null;
  feedbackRequestedAt?: ISODateTime | null;
  feedbackResolvedAt?: ISODateTime | null;
  feedbackFrom?: string | null;
  billable: boolean;
  customFields: CustomField[];
  startedAt?: ISODateTime | null;
  completedAt?: ISODateTime | null;
  archivedAt?: ISODateTime | null;
  /** Set when a WIP policy was explicitly overridden to start this task. */
  wipOverrideReason?: string | null;
  /** Set once the completed task is billed on an invoice line (prevents double billing). */
  invoiceLineId?: UUID | null;
  origin: 'manual' | 'template' | 'generated' | 'ai_suggested' | 'inbox' | 'retro' | 'learning';
  demo?: boolean;
}

export type DependencyType = 'FS' | 'SS' | 'FF' | 'SF';

export interface Dependency extends BaseRecord {
  projectId: UUID;
  predecessorId: UUID;
  successorId: UUID;
  type: DependencyType;
  /** Lag in working days (may be negative = lead). */
  lagDays: number;
}

// ---------------------------------------------------------------- inbox

export interface InboxItem extends BaseRecord {
  text: string;
  kind: 'task' | 'idea' | 'note';
  workType: WorkType;
  capturedAt: ISODateTime;
  state: 'open' | 'triaged' | 'archived';
  triagedToType?: 'task' | 'note' | null;
  triagedToId?: UUID | null;
}

// ---------------------------------------------------------------- requirements

export type ReqPriority = 'must' | 'should' | 'could' | 'wont';
export type ReqReviewStatus = 'draft' | 'in_review' | 'approved' | 'changed' | 'rejected';

export interface Requirement extends BaseRecord {
  projectId: UUID;
  /** Human id, e.g. REQ-001 (unique per project) */
  ref: string;
  title: string;
  description: string;
  source: string;
  priority: ReqPriority;
  acceptanceCriteria: string[];
  reviewStatus: ReqReviewStatus;
  origin: 'manual' | 'import' | 'ai_suggested';
  importId?: UUID | null;
  /** Provenance: e.g. "page 2, paragraph 3" or "line 14" */
  provenance?: string | null;
  approvedAt?: ISODateTime | null;
  changedAt?: ISODateTime | null;
}

export type TraceTargetType = 'wbs_node' | 'task' | 'evidence';

export interface TraceLink extends BaseRecord {
  projectId: UUID;
  requirementId: UUID;
  targetType: TraceTargetType;
  targetId?: UUID | null;
  /** For evidence: description or URL of verification/test evidence. */
  evidence?: string | null;
  verified: boolean;
}

export interface ImportSource extends BaseRecord {
  projectId: UUID;
  filename: string;
  format: 'paste' | 'txt' | 'md' | 'docx' | 'pdf';
  originalText: string;
  /** Pages that could not be read (scanned/no text layer). */
  unreadablePages: number[];
  importedAt: ISODateTime;
  attachmentId?: UUID | null;
}

// ---------------------------------------------------------------- schedule baselines

export interface BaselineEntry {
  taskId: UUID;
  title: string;
  start?: ISODate | null;
  finish?: ISODate | null;
  durationDays?: number | null;
  estimateMinutes?: number | null;
}

export interface Baseline extends BaseRecord {
  projectId: UUID;
  number: number;
  name: string;
  capturedAt: ISODateTime;
  entries: BaselineEntry[];
}

// ---------------------------------------------------------------- notes

export type NoteKind = 'text' | 'sticky' | 'sketch';
export type StickyColor = 'glow' | 'ember' | 'mint' | 'sky' | 'lilac' | 'cream';

export interface StrokePoint {
  x: number;
  y: number;
  /** 0..1, 0.5 when not reported */
  p: number;
}

export interface Stroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: string;
  width: number;
  points: StrokePoint[];
}

export interface SketchData {
  width: number;
  height: number;
  strokes: Stroke[];
}

export interface Note extends BaseRecord {
  projectId?: UUID | null;
  taskId?: UUID | null;
  kind: NoteKind;
  title: string;
  /** Plain text (search, excerpts, sticky notes, older clients). */
  body: string;
  /** Formatted body of a typed note (sanitised editor HTML); null = plain `body` only. */
  bodyHtml?: string | null;
  color: StickyColor;
  tags: string[];
  pinned: boolean;
  layout?: { x: number; y: number; w: number; h: number } | null;
  sketch?: SketchData | null;
  /** Small PNG data URL preview for sketches (bounded). */
  previewDataUrl?: string | null;
  /** Optional transcription for handwriting (only searchable when set). */
  transcription?: string | null;
  linkedTaskIds: UUID[];
  attachmentIds: UUID[];
  /** Incremented on every local edit; used for concurrent-edit detection. */
  rev: number;
  /** When a sync conflict produced this copy, the original note id. */
  conflictOf?: UUID | null;
  demo?: boolean;
}

export interface Attachment extends BaseRecord {
  /** `workspace`: a general file shared with everyone in the workspace (ownerId = workspace id). */
  ownerType: 'project' | 'task' | 'note' | 'requirement' | 'invoice' | 'client' | 'workspace' | 'expense';
  ownerId: UUID;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  /** Local blob key in the platform blob store. */
  localKey?: string | null;
  /** Server storage key once uploaded. */
  remoteKey?: string | null;
  uploadState: 'local' | 'pending' | 'uploaded' | 'failed';
}

// ---------------------------------------------------------------- reminders

export type ReminderTargetType = 'task' | 'milestone' | 'project' | 'invoice';
export type ReminderState = 'scheduled' | 'delivered' | 'snoozed' | 'dismissed' | 'cancelled' | 'missed';

export interface Reminder extends BaseRecord {
  targetType: ReminderTargetType;
  targetId: UUID;
  title: string;
  body: string;
  /** Anchor instant (e.g. the due instant). Fire = anchor - offset. */
  anchorAt: ISODateTime;
  /** Minutes before anchor. Multiple offsets = multiple reminder records. */
  offsetMinutes: number;
  /** IANA tz the user chose; recurrence expands in this zone (DST-safe). */
  timezone: string;
  /** Wall-clock local time for recurrence, HH:mm */
  localTime?: string | null;
  recurrence?: RecurrenceRule | null;
  /** Next computed fire instant (UTC). */
  nextFireAt: ISODateTime | null;
  mode: 'notification' | 'alarm';
  sound: boolean;
  state: ReminderState;
  snoozedUntil?: ISODateTime | null;
  lastDeliveredAt?: ISODateTime | null;
  /** Opened, snoozed or stopped at: fires up to this instant no longer ring. */
  ackAt?: ISODateTime | null;
  /** Dedup key: one OS notification per (reminder id, fire instant). */
  scheduledKey?: string | null;
  /** Numeric id used by OS schedulers (derived deterministically from id). */
  osId: number;
}

// ---------------------------------------------------------------- time tracking

export interface TimeEntry extends BaseRecord {
  projectId: UUID;
  taskId?: UUID | null;
  startedAt: ISODateTime;
  endedAt?: ISODateTime | null; // null = running timer
  minutes: number;
  note?: string;
  billable: boolean;
  source: 'timer' | 'manual' | 'correction';
  /** Set once billed -> prevents double billing. */
  invoiceLineId?: UUID | null;
}

// ---------------------------------------------------------------- activity / events

export type EventType =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'restored'
  | 'status_changed'
  | 'blocked'
  | 'unblocked'
  | 'feedback_requested'
  | 'feedback_resolved'
  | 'requirement_changed'
  | 'wip_override'
  | 'rescheduled'
  | 'baseline_captured'
  | 'invoice_issued'
  | 'payment_recorded'
  | 'comment'
  | 'archived'
  | 'handoff_missed'
  /** A WhatsApp message (invoice, reminder, receipt, quote) was prepared for the client. */
  | 'message_sent';

export interface ActivityEvent extends BaseRecord {
  entityType: EntityType;
  entityId: UUID;
  projectId?: UUID | null;
  type: EventType;
  at: ISODateTime;
  actor: string;
  from?: string | null;
  to?: string | null;
  message?: string | null;
  meta?: Record<string, unknown> | null;
}

// ---------------------------------------------------------------- control

export interface ChangeRequest extends BaseRecord {
  projectId: UUID;
  title: string;
  description: string;
  impact: string;
  requestedBy?: string;
  decision: 'pending' | 'approved' | 'rejected' | 'deferred';
  decidedAt?: ISODateTime | null;
  decisionNote?: string;
  requirementIds: UUID[];
}

export interface Risk extends BaseRecord {
  projectId: UUID;
  title: string;
  /** 1..5 */
  probability: number;
  /** 1..5 */
  impact: number;
  owner: string;
  mitigation: string;
  status: 'open' | 'mitigating' | 'closed' | 'occurred';
}

export interface Issue extends BaseRecord {
  projectId: UUID;
  title: string;
  description: string;
  owner: string;
  status: 'open' | 'in_progress' | 'resolved';
  followUpDate?: ISODate | null;
  resolution?: string;
  taskId?: UUID | null;
}

export interface RetroAction {
  id: UUID;
  text: string;
  taskId?: UUID | null;
}

export interface Retrospective extends BaseRecord {
  projectId?: UUID | null;
  template: 'start_stop_continue' | 'went_well_improve' | 'four_ls';
  title: string;
  date: ISODate;
  /** Section key -> entries */
  sections: Record<string, string[]>;
  actions: RetroAction[];
}

export interface Decision extends BaseRecord {
  projectId?: UUID | null;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  date: ISODate;
}

export interface Lesson extends BaseRecord {
  projectId?: UUID | null;
  text: string;
  tags: string[];
  /** Promoted into a reusable template. */
  templateId?: string | null;
}

export interface Experiment extends BaseRecord {
  projectId?: UUID | null;
  title: string;
  hypothesis: string;
  startDate: ISODate;
  endDate: ISODate;
  measure: string;
  result?: string;
  outcome?: 'pending' | 'validated' | 'invalidated' | 'inconclusive';
  followUp?: string;
  followUpTaskId?: UUID | null;
}

// ---------------------------------------------------------------- skills and learning objectives

/** 0 = not yet, 1 novice, 2 advanced beginner, 3 competent, 4 proficient, 5 expert (Dreyfus). */
export type SkillLevel = 0 | 1 | 2 | 3 | 4 | 5;

/** One practice session or level change in a skill's log. */
export interface PracticeEntry {
  id: UUID;
  date: ISODate;
  minutes: number;
  note: string;
  /** Objective this practice served, if any. */
  objectiveId?: UUID | null;
  /** Set when the entry records a level change. */
  levelFrom?: number | null;
  levelTo?: number | null;
}

export interface Skill extends BaseRecord {
  name: string;
  category: string;
  description: string;
  level: SkillLevel;
  targetLevel: SkillLevel;
  targetDate?: ISODate | null;
  status: 'active' | 'paused' | 'achieved';
  log: PracticeEntry[];
}

export type ObjectiveStatus = 'not_started' | 'in_progress' | 'achieved' | 'dropped';

export interface LearningResource {
  id: UUID;
  title: string;
  /** http(s) only. */
  url?: string | null;
  done: boolean;
}

/** A learning objective: what you will be able to do, how you will know, and how you get there. */
export interface LearningObjective extends BaseRecord {
  title: string;
  /** Why it matters / the outcome in your own words. */
  outcome: string;
  status: ObjectiveStatus;
  skillIds: UUID[];
  projectId?: UUID | null;
  targetDate?: ISODate | null;
  /** Success criteria: how you will know you have it. */
  criteria: ChecklistItem[];
  resources: LearningResource[];
  reflection: string;
  achievedAt?: ISODateTime | null;
  /** Practice tasks created from this objective. */
  taskIds: UUID[];
}

export interface TemplatePhase {
  key: string;
  title: string;
  kind: WbsKind;
  milestone: boolean;
  deliverables: string[];
  tasks: string[];
}

export interface ProjectTemplate extends BaseRecord {
  name: string;
  type: ProjectType;
  description: string;
  phases: TemplatePhase[];
  /** Built-in templates are seeded locally with fixed ids and are not synced. */
  builtIn: boolean;
}

// ---------------------------------------------------------------- billing

export type CurrencyCode = 'USD' | 'AED' | 'KES';
export const CURRENCIES: CurrencyCode[] = ['USD', 'AED', 'KES'];
export type InvoiceStatus = 'draft' | 'issued' | 'partially_paid' | 'paid' | 'overdue' | 'void';

export interface InvoiceTotals {
  subtotal: DecimalString;
  discount: DecimalString;
  taxableAmount: DecimalString;
  tax: DecimalString;
  total: DecimalString;
  paid: DecimalString;
  balance: DecimalString;
}

export interface Invoice extends BaseRecord {
  clientId: UUID;
  projectId?: UUID | null;
  /** Null while draft. Assigned by the series authority on issue. */
  number?: string | null;
  currency: CurrencyCode;
  /** Stored lifecycle state. 'overdue' is derived from dueDate+balance. */
  status: Exclude<InvoiceStatus, 'overdue'>;
  issueDate?: ISODate | null;
  dueDate?: ISODate | null;
  /** Percent discount applied to subtotal, decimal string e.g. "10" */
  discountPercent: DecimalString;
  /** Percent tax e.g. "16" */
  taxRate: DecimalString;
  taxLabel: string;
  notes: string;
  paymentInstructions: string;
  /** Payment methods shown on this invoice (copied from saved methods; locked once issued). */
  paymentMethods?: Pick<PaymentMethod, 'id' | 'label' | 'details'>[] | null;
  /** Optional contact person at the client ("Attention"); locked once issued. */
  attention?: InvoiceContact | null;
  /** Receipt wording per payment id (editable after issue). */
  receipts?: Record<UUID, ReceiptOverride> | null;
  /** Locked snapshots once issued. */
  issuerSnapshot?: IssuerDetails | null;
  clientSnapshot?: Pick<Client, 'name' | 'email' | 'phone' | 'address' | 'taxId'> | null;
  linesSnapshot?: InvoiceLine[] | null;
  totalsSnapshot?: InvoiceTotals | null;
  issuedAt?: ISODateTime | null;
  voidedAt?: ISODateTime | null;
  voidReason?: string | null;
  /** Client-generated key for idempotent issue. */
  issueKey?: string | null;
  /** Pending server issue (synced workspace offline). */
  issuePending?: boolean;
  /** Project type at the time of issue, for audit if classification changes. */
  projectTypeAtIssue?: ProjectType | null;
  /** Repeat this invoice: a new draft with the same lines is made on each `nextDate`. */
  repeat?: InvoiceRepeat | null;
  /** The invoice this one was repeated from. */
  repeatOf?: UUID | null;
}

export type RepeatEvery = 'week' | 'month' | 'quarter' | 'year';

export interface InvoiceRepeat {
  every: RepeatEvery;
  /** Date of the next draft (its issue date). */
  nextDate: ISODate;
  /** Stop after this date (null = until turned off). */
  until?: ISODate | null;
}

export interface InvoiceLine extends BaseRecord {
  invoiceId: UUID;
  description: string;
  quantity: DecimalString;
  unitRate: DecimalString;
  /** Per-line discount percent */
  discountPercent: DecimalString;
  order: number;
  sourceType: 'manual' | 'time' | 'milestone' | 'task' | 'expense';
  sourceIds: UUID[];
}

// ---------------------------------------------------------------- expenses

/** Money spent for work: software, transport, a subcontractor… Optionally billed back to the client. */
export interface Expense extends BaseRecord {
  date: ISODate;
  /** Positive decimal in `currency`. */
  amount: DecimalString;
  currency: CurrencyCode;
  /** e.g. "Software", "Transport" (free text; suggestions in EXPENSE_CATEGORIES). */
  category: string;
  /** Who was paid. */
  vendor: string;
  note: string;
  projectId?: UUID | null;
  clientId?: UUID | null;
  /** The client pays this back: it can be added to their invoice. */
  billable: boolean;
  /** Set once billed (anti double-billing, like time entries). */
  invoiceLineId?: UUID | null;
}

// ---------------------------------------------------------------- quotes

/** draft → sent → accepted → invoiced (or declined). "Expired" is derived from validUntil. */
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'invoiced';

export interface QuoteLine {
  id: UUID;
  description: string;
  quantity: DecimalString;
  unitRate: DecimalString;
  discountPercent: DecimalString;
}

/** A quote (estimate). Lines live inside the quote; accepting it can request a deposit and become an invoice. */
export interface Quote extends BaseRecord {
  /** e.g. "Q-261118-4F2" (unique without a server). */
  number: string;
  clientId: UUID;
  projectId?: UUID | null;
  currency: CurrencyCode;
  status: QuoteStatus;
  issueDate: ISODate;
  validUntil?: ISODate | null;
  lines: QuoteLine[];
  discountPercent: DecimalString;
  taxRate: DecimalString;
  taxLabel: string;
  notes: string;
  /** Scope, timeline, what's included. */
  terms: string;
  paymentMethods?: Pick<PaymentMethod, 'id' | 'label' | 'details'>[] | null;
  attention?: InvoiceContact | null;
  /** Deposit asked for before work starts, percent of the total ("0" = none). */
  depositPercent: DecimalString;
  /** Draft/issued invoice for the deposit. */
  depositInvoiceId?: UUID | null;
  /** Final invoice made from this quote. */
  invoiceId?: UUID | null;
  sentAt?: ISODateTime | null;
  acceptedAt?: ISODateTime | null;
  declinedAt?: ISODateTime | null;
}

export interface Payment extends BaseRecord {
  invoiceId: UUID;
  date: ISODate;
  amount: DecimalString;
  reference: string;
  /** Idempotency key for the record-payment action. */
  paymentKey: string;
}

// ---------------------------------------------------------------- entity registry

export interface EntityMap {
  workspace: Workspace;
  client: Client;
  project: Project;
  wbs_node: WbsNode;
  task: Task;
  dependency: Dependency;
  inbox_item: InboxItem;
  requirement: Requirement;
  trace_link: TraceLink;
  import_source: ImportSource;
  baseline: Baseline;
  note: Note;
  attachment: Attachment;
  reminder: Reminder;
  time_entry: TimeEntry;
  event: ActivityEvent;
  change_request: ChangeRequest;
  risk: Risk;
  issue: Issue;
  retrospective: Retrospective;
  decision: Decision;
  lesson: Lesson;
  experiment: Experiment;
  skill: Skill;
  learning_objective: LearningObjective;
  quote: Quote;
  project_template: ProjectTemplate;
  invoice: Invoice;
  invoice_line: InvoiceLine;
  payment: Payment;
  expense: Expense;
}

export type EntityType = keyof EntityMap;

export const ENTITY_TYPES: EntityType[] = [
  'workspace', 'client', 'project', 'wbs_node', 'task', 'dependency', 'inbox_item',
  'requirement', 'trace_link', 'import_source', 'baseline', 'note', 'attachment',
  'reminder', 'time_entry', 'event', 'change_request', 'risk', 'issue', 'retrospective',
  'decision', 'lesson', 'experiment', 'skill', 'learning_objective', 'project_template', 'quote', 'invoice', 'invoice_line', 'payment',
  'expense',
];

// ---------------------------------------------------------------- sync

export interface OutboxOp {
  /** Idempotency key (UUID). Re-sending the same opId is a no-op on the server. */
  opId: UUID;
  entity: EntityType;
  id: UUID;
  workspaceId: UUID;
  /** Server version the local edit was based on (0 = new). */
  baseVersion: number;
  /** Full record (last-write snapshot); null when deleted=true and purged. */
  data: unknown;
  deleted: boolean;
  createdAt: ISODateTime;
  attempts: number;
  lastError?: string | null;
  state: 'pending' | 'inflight' | 'failed' | 'conflict';
}

export interface SyncConflict {
  entity: EntityType;
  id: UUID;
  local: unknown;
  server: unknown;
  serverVersion: number;
  detectedAt: ISODateTime;
}

export type PushResultStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface PushResult {
  opId: UUID;
  status: PushResultStatus;
  version?: number;
  server?: { data: unknown; version: number; deleted: boolean } | null;
  error?: string | null;
}

export interface PullRecord {
  entity: EntityType;
  id: UUID;
  workspaceId: UUID;
  version: number;
  deleted: boolean;
  data: unknown;
  seq: number;
}
