/**
 * Invoice lifecycle rules (framework free).
 *
 * Stored status: draft → issued → partially_paid → paid; issued/partially_paid
 * → void (only with zero payments). `overdue` is never stored: it is derived
 * when dueDate < today and balance > 0. Drafts are deleted, not voided.
 *
 * Local-only workspaces: the device is the numbering authority
 * (`issueLocally`). Synced workspaces issue through the server command
 * endpoint; see docs/architecture.md.
 */
import { DateTime } from 'luxon';
import type {
  Client,
  CurrencyCode,
  DecimalString,
  ISODate,
  ISODateTime,
  Invoice,
  InvoiceLine,
  InvoiceStatus,
  InvoiceTotals,
  Payment,
  Project,
  TimeEntry,
  UUID,
  WbsNode,
  Workspace,
} from '../model/types';
import {
  computeInvoiceTotals,
  parseDecimal,
  parseExact,
  pow10,
  toDecimalString,
  totalsToMinor,
  withPayments,
} from './money';
import { toCsv } from './csv';

export type InvoiceAction = 'issue' | 'record_payment' | 'void' | 'edit' | 'delete';

export interface Verdict {
  ok: boolean;
  reason?: string;
}

export type BillingErrorCode =
  | 'personal_project'
  | 'self_client'
  | 'billing_disabled'
  | 'no_lines'
  | 'currency_mismatch'
  | 'not_draft'
  | 'not_local_workspace'
  | 'invalid_dates'
  | 'invalid_amount'
  | 'exceeds_balance'
  | 'illegal_transition'
  | 'negative_total';

export class BillingError extends Error {
  constructor(
    readonly code: BillingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BillingError';
  }
}

const OK: Verdict = { ok: true };
const no = (reason: string): Verdict => ({ ok: false, reason });

/** Whether invoices may be created for a project. */
export function canBillProject(
  project: Pick<Project, 'type' | 'billingEnabled'> | null | undefined,
): Verdict {
  if (!project) return OK; // invoices without a project (client-only) are allowed
  if (project.type === 'personal') return no('Personal projects cannot be billed.');
  if (!project.billingEnabled) return no('Billing is not enabled for this project.');
  return OK;
}

export interface CanPerformOptions {
  /** For record_payment: the amount being recorded. */
  amount?: DecimalString;
  /** For issue: the project the invoice belongs to (personal/billing check). */
  project?: Pick<Project, 'type' | 'billingEnabled'> | null;
  /** For issue: number of (non-deleted) lines. */
  lineCount?: number;
  /** For issue: the invoice's client (the self client is never invoiced). */
  client?: Pick<Client, 'kind'> | null;
}

/** Decide whether an action is allowed on an invoice. Pure; no side effects. */
export function canPerform(
  invoice: Pick<Invoice, 'status' | 'issuePending'>,
  totals: InvoiceTotals,
  action: InvoiceAction,
  opts: CanPerformOptions = {},
): Verdict {
  const st = invoice.status;
  switch (action) {
    case 'edit':
      if (st !== 'draft') return no('Issued invoices are locked; void and re-issue to change them.');
      return OK;
    case 'delete':
      if (st !== 'draft') return no('Only drafts can be deleted; issued invoices are voided.');
      if (invoice.issuePending) return no('Issue is pending sync; wait for the server result.');
      return OK;
    case 'issue': {
      if (st !== 'draft') return no('Only drafts can be issued.');
      const bill = canBillProject(opts.project);
      if (!bill.ok) return bill;
      if (opts.client?.kind === 'self') return no('Your own work ("Me (personal)") is never invoiced.');
      if (opts.lineCount !== undefined && opts.lineCount <= 0) return no('Add at least one line.');
      if (parseDecimal(totals.total) < 0n) return no('Invoice total cannot be negative.');
      return OK;
    }
    case 'void':
      if (st === 'draft') return no('Drafts are deleted, not voided.');
      if (st === 'void') return no('Invoice is already void.');
      if (st === 'paid') return no('Paid invoices cannot be voided.');
      if (parseDecimal(totals.paid) !== 0n) return no('Invoices with payments cannot be voided.');
      return OK;
    case 'record_payment': {
      if (st !== 'issued' && st !== 'partially_paid')
        return no(st === 'paid' ? 'Invoice is already paid.' : `Cannot record payments on a ${st} invoice.`);
      if (opts.amount === undefined) return OK;
      let amt: bigint;
      try {
        if (!fitsScale(opts.amount, 2)) return no('Amount has more than 2 decimal places.');
        amt = parseDecimal(opts.amount);
      } catch {
        return no('Amount is not a valid number.');
      }
      if (amt <= 0n) return no('Payment amount must be greater than zero.');
      if (amt > parseDecimal(totals.balance)) return no('Payment exceeds the balance due.');
      return OK;
    }
  }
}

/** Stored status implied by totals for a non-draft, non-void invoice. */
export function statusAfterPayment(totals: InvoiceTotals): 'issued' | 'partially_paid' | 'paid' {
  const t = totalsToMinor(totals);
  if (t.balance <= 0n) return 'paid';
  if (t.paid > 0n) return 'partially_paid';
  return 'issued';
}

/** Display status, deriving `overdue` (dueDate < today with balance > 0). */
export function effectiveStatus(
  invoice: Pick<Invoice, 'status' | 'dueDate'>,
  totals: InvoiceTotals,
  today: ISODate,
): InvoiceStatus {
  if (invoice.status === 'draft' || invoice.status === 'void') return invoice.status;
  const st = statusAfterPayment(totals);
  if (st !== 'paid' && invoice.dueDate && invoice.dueDate < today) return 'overdue';
  return st;
}

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  partially_paid: 'Partially paid',
  paid: 'Paid',
  overdue: 'Overdue',
  void: 'Void',
};

/**
 * Totals for display: issued invoices use their locked snapshot (lines can't
 * change), drafts are computed live. Payments always come from records.
 */
export function totalsForInvoice(
  invoice: Pick<Invoice, 'status' | 'totalsSnapshot' | 'discountPercent' | 'taxRate'>,
  lines: readonly InvoiceLine[],
  payments: readonly Pick<Payment, 'amount' | 'deletedAt'>[],
): InvoiceTotals {
  if (invoice.status !== 'draft' && invoice.totalsSnapshot) return withPayments(invoice.totalsSnapshot, payments);
  return computeInvoiceTotals(lines, invoice, payments);
}

// ------------------------------------------------------------------ numbering

export function formatInvoiceNumber(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

/** Highest sequence already used for a prefix (to initialise a server series). */
export function highestSeqForPrefix(numbers: readonly (string | null | undefined)[], prefix: string): number {
  let max = 0;
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`);
  for (const n of numbers) {
    const m = n ? re.exec(n) : null;
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  return max;
}

export function addDays(date: ISODate, days: number): ISODate {
  const d = DateTime.fromISO(date, { zone: 'utc' });
  if (!d.isValid) throw new BillingError('invalid_dates', `Invalid date ${date}`);
  return d.plus({ days }).toISODate() ?? date;
}

export interface IssueLocallyInput {
  invoice: Invoice;
  lines: readonly InvoiceLine[];
  client: Pick<Client, 'name' | 'email' | 'address' | 'taxId'> & Partial<Pick<Client, 'kind' | 'phone'>>;
  workspace: Workspace;
  project?: Project | null;
  today: ISODate;
  now: ISODateTime;
  idempotencyKey: string;
  /** Currencies of any other linked sources (e.g. a rate card) that must match. */
  sourceCurrencies?: CurrencyCode[];
}

export interface IssueResult {
  /** True when this exact issue already happened (same idempotency key). */
  noop: boolean;
  number: string;
  invoicePatch: Partial<Invoice>;
  workspacePatch: Partial<Workspace>;
}

/**
 * Issue an invoice in a local-only workspace. The caller MUST apply
 * `invoicePatch` and `workspacePatch` in one SQLite transaction, and must
 * serialize calls per workspace (read the workspace counter inside that
 * transaction) so that two attempts can never use the same number.
 */
export function issueLocally(input: IssueLocallyInput): IssueResult {
  const { invoice, workspace, project, today, now, idempotencyKey } = input;
  if (invoice.status !== 'draft') {
    if (invoice.issueKey && invoice.issueKey === idempotencyKey && invoice.number) {
      return { noop: true, number: invoice.number, invoicePatch: {}, workspacePatch: {} };
    }
    throw new BillingError('not_draft', 'Invoice has already been issued.');
  }
  if (workspace.mode !== 'local')
    throw new BillingError('not_local_workspace', 'Synced workspaces issue through the server.');
  if (input.client.kind === 'self')
    throw new BillingError('self_client', 'Your own work ("Me (personal)") is never invoiced.');
  if (project) {
    if (project.type === 'personal')
      throw new BillingError('personal_project', 'Personal projects cannot be billed.');
    if (!project.billingEnabled)
      throw new BillingError('billing_disabled', 'Billing is not enabled for this project.');
  }
  const lines = input.lines
    .filter((l) => !l.deletedAt && l.invoiceId === invoice.id)
    .sort((a, b) => a.order - b.order);
  if (lines.length === 0) throw new BillingError('no_lines', 'Add at least one line before issuing.');
  // Task lines are priced per client (client rate) and may span projects; time and
  // milestone lines are priced in the project's currency.
  const linked = lines.some((l) => l.sourceType === 'time' || l.sourceType === 'milestone');
  if (linked && project && project.currency !== invoice.currency)
    throw new BillingError(
      'currency_mismatch',
      `Invoice currency ${invoice.currency} differs from project currency ${project.currency}.`,
    );
  for (const c of input.sourceCurrencies ?? [])
    if (c !== invoice.currency)
      throw new BillingError('currency_mismatch', `Linked source in ${c} cannot be billed in ${invoice.currency}.`);

  const totals = computeInvoiceTotals(lines, invoice, []);
  if (parseDecimal(totals.total) < 0n) throw new BillingError('negative_total', 'Invoice total cannot be negative.');

  const issueDate = invoice.issueDate ?? today;
  const dueDate = invoice.dueDate ?? addDays(issueDate, workspace.issuer.defaultPaymentTermsDays);
  if (dueDate < issueDate) throw new BillingError('invalid_dates', 'Due date is before the issue date.');

  const seq = workspace.localInvoiceSeq + 1;
  const number = formatInvoiceNumber(workspace.issuer.invoicePrefix, seq);
  const issuer = structuredClone(workspace.issuer);
  return {
    noop: false,
    number,
    invoicePatch: {
      number,
      status: 'issued',
      issueDate,
      dueDate,
      issuedAt: now,
      updatedAt: now,
      issueKey: idempotencyKey,
      issuePending: false,
      issuerSnapshot: issuer,
      clientSnapshot: {
        name: input.client.name,
        email: input.client.email,
        phone: input.client.phone,
        address: input.client.address,
        taxId: input.client.taxId,
      },
      linesSnapshot: lines.map((l) => structuredClone(l)),
      totalsSnapshot: totals,
      projectTypeAtIssue: project?.type ?? null,
      paymentInstructions: invoice.paymentInstructions || issuer.paymentInstructions || '',
    },
    workspacePatch: { localInvoiceSeq: seq, updatedAt: now },
  };
}

export interface RecordPaymentInput {
  invoice: Invoice;
  totals: InvoiceTotals;
  existingPayments: readonly Payment[];
  amount: DecimalString;
  date: ISODate;
  reference: string;
  paymentKey: string;
  now: ISODateTime;
  newId: () => UUID;
}

export interface RecordPaymentResult {
  noop: boolean;
  payment: Payment;
  statusPatch: Partial<Invoice>;
  totals: InvoiceTotals;
}

/** Record a payment; idempotent by `paymentKey` (a retry returns the original). */
export function recordPayment(input: RecordPaymentInput): RecordPaymentResult {
  const { invoice, totals, paymentKey } = input;
  const prior = input.existingPayments.find((p) => p.paymentKey === paymentKey && p.invoiceId === invoice.id);
  if (prior) return { noop: true, payment: prior, statusPatch: {}, totals };
  let amountMinor: bigint;
  try {
    amountMinor = parseDecimal(input.amount);
  } catch {
    throw new BillingError('invalid_amount', 'Amount is not a valid number.');
  }
  if (!fitsScale(input.amount, 2))
    throw new BillingError('invalid_amount', 'Amount has more than 2 decimal places.');
  const v = canPerform(invoice, totals, 'record_payment', { amount: input.amount });
  if (!v.ok) {
    const payable = invoice.status === 'issued' || invoice.status === 'partially_paid';
    const code: BillingErrorCode = !payable
      ? 'illegal_transition'
      : amountMinor <= 0n
        ? 'invalid_amount'
        : 'exceeds_balance';
    throw new BillingError(code, v.reason ?? 'Payment not allowed.');
  }
  const payment: Payment = {
    id: input.newId(),
    workspaceId: invoice.workspaceId,
    createdAt: input.now,
    updatedAt: input.now,
    version: 0,
    deletedAt: null,
    invoiceId: invoice.id,
    date: input.date,
    amount: toDecimalString(amountMinor),
    reference: input.reference,
    paymentKey,
  };
  const t = totalsToMinor(totals);
  const paid = t.paid + amountMinor;
  const next: InvoiceTotals = { ...totals, paid: toDecimalString(paid), balance: toDecimalString(t.total - paid) };
  return { noop: false, payment, statusPatch: { status: statusAfterPayment(next), updatedAt: input.now }, totals: next };
}

/** True when the decimal has no non-zero digits beyond `scale` places. */
export function fitsScale(s: DecimalString, scale: number): boolean {
  const x = parseExact(s);
  return x.s <= scale || x.n % pow10(x.s - scale) === 0n;
}

export function voidInvoice(invoice: Invoice, totals: InvoiceTotals, reason: string, now: ISODateTime): Partial<Invoice> {
  const v = canPerform(invoice, totals, 'void');
  if (!v.ok) throw new BillingError('illegal_transition', v.reason ?? 'Cannot void.');
  return { status: 'void', voidedAt: now, voidReason: reason, updatedAt: now };
}

// ------------------------------------------------------------------ line builders

export interface BuiltLines<P> {
  lines: InvoiceLine[];
  patches: { id: UUID; patch: P }[];
  skipped: { id: UUID; reason: string }[];
}

export interface BuildFromTimeInput {
  entries: readonly TimeEntry[];
  /** taskId → title */
  taskTitles: Readonly<Record<string, string>>;
  rate: DecimalString;
  invoiceId: UUID;
  workspaceId: UUID;
  existingLines: readonly InvoiceLine[];
  now: ISODateTime;
  newId: () => UUID;
  /** Description for entries without a task. */
  generalLabel?: string;
}

/** minutes → hours with 3 decimals (half-up), e.g. 25 → "0.417". */
export function minutesToHours(minutes: number): DecimalString {
  return toDecimalString(roundHalfUpDiv(BigInt(Math.round(minutes)) * 1000n, 60n), 3);
}

function roundHalfUpDiv(n: bigint, d: bigint): bigint {
  const neg = n < 0n !== d < 0n;
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  let q = a / b;
  if ((a % b) * 2n >= b) q += 1n;
  return neg ? -q : q;
}

/**
 * Turn billable, finished, not-yet-billed time entries into invoice lines (one
 * per task). Returns entry patches that set `invoiceLineId` — apply them in the
 * same transaction as the lines so time can never be billed twice.
 */
export function buildLinesFromTime(input: BuildFromTimeInput): BuiltLines<Pick<TimeEntry, 'invoiceLineId' | 'updatedAt'>> {
  const alreadyBilled = new Set<UUID>();
  for (const l of input.existingLines) if (!l.deletedAt && l.sourceType === 'time') for (const s of l.sourceIds) alreadyBilled.add(s);
  const skipped: { id: UUID; reason: string }[] = [];
  const groups = new Map<string, TimeEntry[]>();
  for (const e of input.entries) {
    if (e.deletedAt) skipped.push({ id: e.id, reason: 'deleted' });
    else if (e.invoiceLineId || alreadyBilled.has(e.id)) skipped.push({ id: e.id, reason: 'already billed' });
    else if (!e.billable) skipped.push({ id: e.id, reason: 'not billable' });
    else if (!e.endedAt) skipped.push({ id: e.id, reason: 'timer running' });
    else if (!(e.minutes > 0)) skipped.push({ id: e.id, reason: 'no time' });
    else {
      const k = e.taskId ?? '';
      const g = groups.get(k);
      if (g) g.push(e);
      else groups.set(k, [e]);
    }
  }
  let order = input.existingLines.reduce((m, l) => (l.deletedAt ? m : Math.max(m, l.order)), -1) + 1;
  const lines: InvoiceLine[] = [];
  const patches: { id: UUID; patch: Pick<TimeEntry, 'invoiceLineId' | 'updatedAt'> }[] = [];
  const keys = [...groups.keys()].sort((a, b) => {
    const ta = a ? (input.taskTitles[a] ?? a) : '￿';
    const tb = b ? (input.taskTitles[b] ?? b) : '￿';
    return ta.localeCompare(tb);
  });
  for (const k of keys) {
    const entries = groups.get(k) ?? [];
    const minutes = entries.reduce((s, e) => s + e.minutes, 0);
    const id = input.newId();
    const title = k ? (input.taskTitles[k] ?? 'Task') : (input.generalLabel ?? 'General time');
    lines.push({
      id,
      workspaceId: input.workspaceId,
      createdAt: input.now,
      updatedAt: input.now,
      version: 0,
      deletedAt: null,
      invoiceId: input.invoiceId,
      description: title,
      quantity: minutesToHours(minutes),
      unitRate: input.rate,
      discountPercent: '0',
      order: order++,
      sourceType: 'time',
      sourceIds: entries.map((e) => e.id),
    });
    for (const e of entries) patches.push({ id: e.id, patch: { invoiceLineId: id, updatedAt: input.now } });
  }
  return { lines, patches, skipped };
}

export interface BuildFromMilestonesInput {
  nodes: readonly WbsNode[];
  invoiceId: UUID;
  workspaceId: UUID;
  existingLines: readonly InvoiceLine[];
  now: ISODateTime;
  newId: () => UUID;
}

/** Approved milestones with a billing amount that were never billed → lines. */
export function buildLinesFromMilestones(
  input: BuildFromMilestonesInput,
): BuiltLines<Pick<WbsNode, 'invoiceLineId' | 'updatedAt'>> {
  const alreadyBilled = new Set<UUID>();
  for (const l of input.existingLines) if (!l.deletedAt && l.sourceType === 'milestone') for (const s of l.sourceIds) alreadyBilled.add(s);
  let order = input.existingLines.reduce((m, l) => (l.deletedAt ? m : Math.max(m, l.order)), -1) + 1;
  const out: BuiltLines<Pick<WbsNode, 'invoiceLineId' | 'updatedAt'>> = { lines: [], patches: [], skipped: [] };
  const sorted = [...input.nodes].sort((a, b) => (a.milestoneDate ?? '').localeCompare(b.milestoneDate ?? '') || a.order - b.order);
  for (const n of sorted) {
    let amount: bigint | null = null;
    try {
      amount = n.billingAmount ? parseDecimal(n.billingAmount) : null;
    } catch {
      amount = null;
    }
    if (n.deletedAt) out.skipped.push({ id: n.id, reason: 'deleted' });
    else if (!n.milestone) out.skipped.push({ id: n.id, reason: 'not a milestone' });
    else if (!n.approved) out.skipped.push({ id: n.id, reason: 'not approved' });
    else if (n.invoiceLineId || alreadyBilled.has(n.id)) out.skipped.push({ id: n.id, reason: 'already billed' });
    else if (amount === null || amount <= 0n) out.skipped.push({ id: n.id, reason: 'no billing amount' });
    else {
      const id = input.newId();
      out.lines.push({
        id,
        workspaceId: input.workspaceId,
        createdAt: input.now,
        updatedAt: input.now,
        version: 0,
        deletedAt: null,
        invoiceId: input.invoiceId,
        description: `Milestone: ${n.title}`,
        quantity: '1',
        unitRate: toDecimalString(amount),
        discountPercent: '0',
        order: order++,
        sourceType: 'milestone',
        sourceIds: [n.id],
      });
      out.patches.push({ id: n.id, patch: { invoiceLineId: id, updatedAt: input.now } });
    }
  }
  return out;
}

/**
 * Lines removed from a draft must release their sources so they can be billed
 * again: returns the source ids to clear `invoiceLineId` on.
 */
export function releasedSources(line: InvoiceLine): { type: 'time' | 'milestone' | 'task' | 'expense'; ids: UUID[] } | null {
  if (line.sourceType === 'manual') return null;
  return { type: line.sourceType, ids: [...line.sourceIds] };
}

// ------------------------------------------------------------------ csv

export interface InvoiceCsvRow {
  invoice: Pick<Invoice, 'number' | 'currency' | 'issueDate' | 'dueDate'>;
  clientName: string;
  projectName?: string;
  status: InvoiceStatus;
  totals: InvoiceTotals;
}

export const INVOICE_CSV_HEADERS = [
  'Number',
  'Client',
  'Project',
  'Currency',
  'Status',
  'Issue date',
  'Due date',
  'Subtotal',
  'Discount',
  'Tax',
  'Total',
  'Paid',
  'Balance',
];

/** CSV export; amounts are per-invoice in their own ISO currency (never mixed). */
export function invoicesCsv(rows: readonly InvoiceCsvRow[]): string {
  return toCsv(
    INVOICE_CSV_HEADERS,
    rows.map((r) => [
      r.invoice.number ?? '(draft)',
      r.clientName,
      r.projectName ?? '',
      r.invoice.currency,
      INVOICE_STATUS_LABEL[r.status],
      r.invoice.issueDate ?? '',
      r.invoice.dueDate ?? '',
      r.totals.subtotal,
      r.totals.discount,
      r.totals.tax,
      r.totals.total,
      r.totals.paid,
      r.totals.balance,
    ]),
  );
}

/** Outstanding balances subtotalled per currency (for dashboards). */
export function outstandingByCurrency(
  rows: readonly { currency: CurrencyCode; status: InvoiceStatus; totals: InvoiceTotals }[],
): Partial<Record<CurrencyCode, { balance: DecimalString; count: number; overdue: number }>> {
  const acc = new Map<CurrencyCode, { b: bigint; count: number; overdue: number }>();
  for (const r of rows) {
    if (r.status === 'draft' || r.status === 'void' || r.status === 'paid') continue;
    const cur = acc.get(r.currency) ?? { b: 0n, count: 0, overdue: 0 };
    cur.b += parseDecimal(r.totals.balance);
    cur.count++;
    if (r.status === 'overdue') cur.overdue++;
    acc.set(r.currency, cur);
  }
  const out: Partial<Record<CurrencyCode, { balance: DecimalString; count: number; overdue: number }>> = {};
  for (const [k, v] of acc) out[k] = { balance: toDecimalString(v.b), count: v.count, overdue: v.overdue };
  return out;
}
