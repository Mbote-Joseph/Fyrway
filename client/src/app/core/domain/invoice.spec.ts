import { describe, expect, it } from 'vitest';
import type { Invoice, InvoiceLine, Payment, Project, TimeEntry, WbsNode, Workspace } from '../model/types';
import {
  BillingError,
  buildLinesFromMilestones,
  buildLinesFromTime,
  canBillProject,
  canPerform,
  effectiveStatus,
  fitsScale,
  formatInvoiceNumber,
  highestSeqForPrefix,
  invoicesCsv,
  issueLocally,
  minutesToHours,
  outstandingByCurrency,
  recordPayment,
  statusAfterPayment,
  totalsForInvoice,
  voidInvoice,
} from './invoice';
import { computeInvoiceTotals } from './money';
import { parseCsv } from './csv';

const NOW = '2026-11-16T10:00:00.000Z';
const TODAY = '2026-11-16';
let n = 0;
const newId = () => `id-${++n}`;

const base = { workspaceId: 'ws1', createdAt: NOW, updatedAt: NOW, version: 0, deletedAt: null };

function workspace(over: Partial<Workspace> = {}): Workspace {
  return {
    ...base,
    id: 'ws1',
    name: 'Studio',
    mode: 'local',
    localInvoiceSeq: 0,
    issuer: {
      businessName: 'Ember Studio',
      invoicePrefix: 'FYR',
      defaultCurrency: 'USD',
      defaultPaymentTermsDays: 14,
      paymentInstructions: 'Bank transfer to 123',
    },
    settings: {
      workingDays: [1, 2, 3, 4, 5],
      holidays: [],
      weeklyCapacityHours: 40,
      wipLimit: 0,
      statusWipLimits: {},
      agingThresholdDays: 7,
      timezone: 'Africa/Nairobi',
      privacyMode: false,
      traceabilityExpected: false,
    },
    ...over,
  };
}

function project(over: Partial<Project> = {}): Project {
  return {
    ...base,
    id: 'p1',
    name: 'Website',
    type: 'freelance',
    status: 'active',
    clientId: 'c1',
    billingEnabled: true,
    currency: 'USD',
    hourlyRate: '80',
    color: '#000',
    objective: '',
    scope: '',
    reviewCriteria: '',
    owners: [],
    contacts: [],
    wipLimit: 0,
    tags: [],
    customFields: [],
    ...over,
  };
}

function invoice(over: Partial<Invoice> = {}): Invoice {
  return {
    ...base,
    id: 'inv1',
    clientId: 'c1',
    projectId: 'p1',
    number: null,
    currency: 'USD',
    status: 'draft',
    discountPercent: '0',
    taxRate: '16',
    taxLabel: 'VAT',
    notes: '',
    paymentInstructions: '',
    ...over,
  };
}

function line(over: Partial<InvoiceLine> = {}): InvoiceLine {
  return {
    ...base,
    id: newId(),
    invoiceId: 'inv1',
    description: 'Design',
    quantity: '10',
    unitRate: '100',
    discountPercent: '0',
    order: 0,
    sourceType: 'manual',
    sourceIds: [],
    ...over,
  };
}

const client = { name: 'Acme', email: 'ap@acme.test', address: 'Nairobi', taxId: 'P0001' };
const totals = (inv: Invoice, lines: InvoiceLine[], pays: string[] = []) => computeInvoiceTotals(lines, inv, pays);

describe('canBillProject', () => {
  it('rejects personal and non-billing projects', () => {
    expect(canBillProject(project({ type: 'personal', billingEnabled: false })).ok).toBe(false);
    expect(canBillProject(project({ type: 'personal', billingEnabled: true })).reason).toMatch(/Personal/);
    expect(canBillProject(project({ billingEnabled: false })).ok).toBe(false);
    expect(canBillProject(project({ type: 'thesis' })).ok).toBe(true);
    expect(canBillProject(null).ok).toBe(true);
  });
});

describe('canPerform', () => {
  const lines = [line()];
  const t0 = totals(invoice(), lines);
  it('allows edit/delete/issue only on drafts', () => {
    expect(canPerform(invoice(), t0, 'edit').ok).toBe(true);
    expect(canPerform(invoice(), t0, 'delete').ok).toBe(true);
    expect(canPerform(invoice(), t0, 'issue', { lineCount: 1, project: project() }).ok).toBe(true);
    for (const st of ['issued', 'partially_paid', 'paid', 'void'] as const) {
      expect(canPerform(invoice({ status: st }), t0, 'edit').ok).toBe(false);
      expect(canPerform(invoice({ status: st }), t0, 'delete').ok).toBe(false);
      expect(canPerform(invoice({ status: st }), t0, 'issue').ok).toBe(false);
    }
  });
  it('blocks delete while an issue is pending', () => {
    expect(canPerform(invoice({ issuePending: true }), t0, 'delete').ok).toBe(false);
  });
  it('rejects issuing personal projects, empty drafts and negative totals', () => {
    expect(canPerform(invoice(), t0, 'issue', { project: project({ type: 'personal' }) }).ok).toBe(false);
    expect(canPerform(invoice(), t0, 'issue', { lineCount: 0 }).ok).toBe(false);
    const neg = totals(invoice(), [line({ quantity: '-1' })]);
    expect(canPerform(invoice(), neg, 'issue').ok).toBe(false);
  });
  it('voids only issued/partially paid with zero payments; drafts are deleted', () => {
    expect(canPerform(invoice(), t0, 'void').reason).toMatch(/deleted/);
    expect(canPerform(invoice({ status: 'issued' }), t0, 'void').ok).toBe(true);
    expect(canPerform(invoice({ status: 'issued' }), totals(invoice(), lines, ['1']), 'void').ok).toBe(false);
    expect(canPerform(invoice({ status: 'paid' }), t0, 'void').ok).toBe(false);
    expect(canPerform(invoice({ status: 'void' }), t0, 'void').ok).toBe(false);
  });
  it('validates payment amounts against balance', () => {
    const iss = invoice({ status: 'issued' });
    expect(canPerform(iss, t0, 'record_payment', { amount: '1160.00' }).ok).toBe(true);
    expect(canPerform(iss, t0, 'record_payment', { amount: '1160.01' }).ok).toBe(false);
    expect(canPerform(iss, t0, 'record_payment', { amount: '0' }).ok).toBe(false);
    expect(canPerform(iss, t0, 'record_payment', { amount: '-5' }).ok).toBe(false);
    expect(canPerform(iss, t0, 'record_payment', { amount: 'abc' }).ok).toBe(false);
    expect(canPerform(iss, t0, 'record_payment', { amount: '1.005' }).ok).toBe(false);
    expect(canPerform(iss, t0, 'record_payment', { amount: '1.500' }).ok).toBe(true);
    expect(canPerform(invoice(), t0, 'record_payment', { amount: '1' }).ok).toBe(false);
    expect(canPerform(invoice({ status: 'void' }), t0, 'record_payment', { amount: '1' }).ok).toBe(false);
    expect(canPerform(invoice({ status: 'paid' }), t0, 'record_payment', { amount: '1' }).reason).toMatch(/already paid/);
  });
  it('fitsScale', () => {
    expect(fitsScale('1.230', 2)).toBe(true);
    expect(fitsScale('1.231', 2)).toBe(false);
  });
});

describe('status derivation', () => {
  const lines = [line()];
  it('statusAfterPayment', () => {
    expect(statusAfterPayment(totals(invoice(), lines))).toBe('issued');
    expect(statusAfterPayment(totals(invoice(), lines, ['100']))).toBe('partially_paid');
    expect(statusAfterPayment(totals(invoice(), lines, ['1160']))).toBe('paid');
  });
  it('effectiveStatus derives overdue from due date and balance', () => {
    const t = totals(invoice(), lines);
    expect(effectiveStatus(invoice({ status: 'issued', dueDate: '2026-11-15' }), t, TODAY)).toBe('overdue');
    expect(effectiveStatus(invoice({ status: 'issued', dueDate: TODAY }), t, TODAY)).toBe('issued');
    expect(effectiveStatus(invoice({ status: 'partially_paid', dueDate: '2026-01-01' }), totals(invoice(), lines, ['1']), TODAY)).toBe('overdue');
    expect(effectiveStatus(invoice({ status: 'issued', dueDate: '2026-01-01' }), totals(invoice(), lines, ['1160']), TODAY)).toBe('paid');
    expect(effectiveStatus(invoice({ status: 'draft', dueDate: '2026-01-01' }), t, TODAY)).toBe('draft');
    expect(effectiveStatus(invoice({ status: 'void', dueDate: '2026-01-01' }), t, TODAY)).toBe('void');
  });
  it('totalsForInvoice uses the locked snapshot once issued', () => {
    const lines2 = [line()];
    const snap = totals(invoice(), lines2);
    const inv = invoice({ status: 'issued', totalsSnapshot: snap });
    const t = totalsForInvoice(inv, [line({ unitRate: '999' })], [{ amount: '60', deletedAt: null }]);
    expect(t.total).toBe('1160.00');
    expect(t.balance).toBe('1100.00');
    expect(totalsForInvoice(invoice(), [line({ quantity: '1' })], []).total).toBe('116.00');
  });
});

describe('issueLocally', () => {
  const lines = [line({ order: 1, description: 'B' }), line({ order: 0, description: 'A' })];
  it('assigns the next number, snapshots and default dates', () => {
    const ws = workspace({ localInvoiceSeq: 41 });
    const r = issueLocally({ invoice: invoice(), lines, client, workspace: ws, project: project(), today: TODAY, now: NOW, idempotencyKey: 'k1' });
    expect(r.noop).toBe(false);
    expect(r.number).toBe('FYR-0042');
    expect(r.workspacePatch.localInvoiceSeq).toBe(42);
    const p = r.invoicePatch;
    expect(p).toMatchObject({
      status: 'issued',
      number: 'FYR-0042',
      issueDate: TODAY,
      dueDate: '2026-11-30',
      issuedAt: NOW,
      issueKey: 'k1',
      projectTypeAtIssue: 'freelance',
      paymentInstructions: 'Bank transfer to 123',
      clientSnapshot: client,
    });
    expect(p.linesSnapshot?.map((l) => l.description)).toEqual(['A', 'B']);
    expect(p.totalsSnapshot?.total).toBe('2320.00');
    expect(p.issuerSnapshot?.businessName).toBe('Ember Studio');
    // snapshot is a copy, not a reference
    ws.issuer.businessName = 'Changed';
    expect(p.issuerSnapshot?.businessName).toBe('Ember Studio');
  });

  it('keeps explicit dates and rejects due before issue', () => {
    const r = issueLocally({ invoice: invoice({ issueDate: '2026-11-01', dueDate: '2026-12-31' }), lines, client, workspace: workspace(), project: project(), today: TODAY, now: NOW, idempotencyKey: 'k' });
    expect(r.invoicePatch.dueDate).toBe('2026-12-31');
    expect(r.invoicePatch.issueDate).toBe('2026-11-01');
    expect(() => issueLocally({ invoice: invoice({ issueDate: '2026-11-10', dueDate: '2026-11-01' }), lines, client, workspace: workspace(), project: project(), today: TODAY, now: NOW, idempotencyKey: 'k' })).toThrow(/Due date/);
  });

  it('is idempotent for the same key and rejects re-issue with another key', () => {
    const ws = workspace();
    const r = issueLocally({ invoice: invoice(), lines, client, workspace: ws, project: project(), today: TODAY, now: NOW, idempotencyKey: 'k1' });
    const issued = { ...invoice(), ...r.invoicePatch } as Invoice;
    const ws2 = { ...ws, ...r.workspacePatch };
    const again = issueLocally({ invoice: issued, lines, client, workspace: ws2, project: project(), today: TODAY, now: NOW, idempotencyKey: 'k1' });
    expect(again).toEqual({ noop: true, number: 'FYR-0001', invoicePatch: {}, workspacePatch: {} });
    expect(() => issueLocally({ invoice: issued, lines, client, workspace: ws2, project: project(), today: TODAY, now: NOW, idempotencyKey: 'k2' })).toThrow(BillingError);
  });

  const codeOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as BillingError).code;
    }
    return null;
  };

  it('rejects personal/billing-disabled projects, empty invoices, synced workspaces, currency mismatch', () => {
    const args = { invoice: invoice(), lines, client, workspace: workspace(), project: project(), today: TODAY, now: NOW, idempotencyKey: 'k' };
    expect(codeOf(() => issueLocally({ ...args, project: project({ type: 'personal' }) }))).toBe('personal_project');
    expect(codeOf(() => issueLocally({ ...args, project: project({ billingEnabled: false }) }))).toBe('billing_disabled');
    expect(codeOf(() => issueLocally({ ...args, lines: [] }))).toBe('no_lines');
    expect(codeOf(() => issueLocally({ ...args, lines: [line({ deletedAt: NOW })] }))).toBe('no_lines');
    expect(codeOf(() => issueLocally({ ...args, lines: [line({ invoiceId: 'other' })] }))).toBe('no_lines');
    expect(codeOf(() => issueLocally({ ...args, workspace: workspace({ mode: 'synced' }) }))).toBe('not_local_workspace');
    expect(codeOf(() => issueLocally({ ...args, invoice: invoice({ currency: 'KES' }), lines: [line({ sourceType: 'time', sourceIds: ['t'] })] }))).toBe('currency_mismatch');
    expect(codeOf(() => issueLocally({ ...args, sourceCurrencies: ['AED'] }))).toBe('currency_mismatch');
    // manual-only lines may use another currency than the project default
    expect(codeOf(() => issueLocally({ ...args, invoice: invoice({ currency: 'KES' }) }))).toBeNull();
  });

  it('serialized concurrent issue attempts never reuse a number', () => {
    // Simulates the SQLite transaction: read counter, issue, write counter + invoice.
    let ws = workspace();
    const store = new Map<string, Invoice>();
    for (let i = 0; i < 5; i++) store.set(`inv${i}`, invoice({ id: `inv${i}` }));
    const attempts = ['inv0', 'inv1', 'inv0', 'inv2', 'inv1', 'inv3', 'inv4', 'inv3'];
    const keys: Record<string, string> = { inv0: 'a', inv1: 'b', inv2: 'c', inv3: 'd', inv4: 'e' };
    const txn = (id: string) => {
      const inv = store.get(id) as Invoice;
      const r = issueLocally({ invoice: inv, lines: lines.map((l) => ({ ...l, invoiceId: id })), client, workspace: ws, project: project(), today: TODAY, now: NOW, idempotencyKey: keys[id] as string });
      store.set(id, { ...inv, ...r.invoicePatch });
      ws = { ...ws, ...r.workspacePatch };
      return r;
    };
    const results = attempts.map(txn);
    expect(results.filter((r) => r.noop)).toHaveLength(3);
    const numbers = [...store.values()].map((i) => i.number);
    expect(new Set(numbers).size).toBe(5);
    expect(numbers.sort()).toEqual(['FYR-0001', 'FYR-0002', 'FYR-0003', 'FYR-0004', 'FYR-0005']);
    expect(ws.localInvoiceSeq).toBe(5);
  });

  it('numbering helpers', () => {
    expect(formatInvoiceNumber('FYR', 7)).toBe('FYR-0007');
    expect(formatInvoiceNumber('A', 12345)).toBe('A-12345');
    expect(highestSeqForPrefix(['FYR-0003', 'FYR-0012', 'X-0099', null, 'FYR-abc'], 'FYR')).toBe(12);
    expect(highestSeqForPrefix(['A.B-0002'], 'A.B')).toBe(2);
    expect(highestSeqForPrefix(['AxB-0002'], 'A.B')).toBe(0);
  });
});

describe('recordPayment', () => {
  const lines = [line()];
  const issued = invoice({ status: 'issued', number: 'FYR-0001' });
  const t = totals(issued, lines);
  it('records a partial payment then a final payment', () => {
    const r1 = recordPayment({ invoice: issued, totals: t, existingPayments: [], amount: '160', date: TODAY, reference: 'MPESA-1', paymentKey: 'pk1', now: NOW, newId });
    expect(r1.noop).toBe(false);
    expect(r1.payment).toMatchObject({ amount: '160.00', invoiceId: 'inv1', paymentKey: 'pk1', reference: 'MPESA-1', version: 0 });
    expect(r1.statusPatch.status).toBe('partially_paid');
    expect(r1.totals.balance).toBe('1000.00');
    const inv2 = { ...issued, ...r1.statusPatch } as Invoice;
    const r2 = recordPayment({ invoice: inv2, totals: r1.totals, existingPayments: [r1.payment], amount: '1000.00', date: TODAY, reference: '', paymentKey: 'pk2', now: NOW, newId });
    expect(r2.statusPatch.status).toBe('paid');
    expect(r2.totals.balance).toBe('0.00');
  });
  it('is idempotent by payment key', () => {
    const r1 = recordPayment({ invoice: issued, totals: t, existingPayments: [], amount: '100', date: TODAY, reference: '', paymentKey: 'pk', now: NOW, newId });
    const retry = recordPayment({ invoice: { ...issued, ...r1.statusPatch } as Invoice, totals: r1.totals, existingPayments: [r1.payment], amount: '100', date: TODAY, reference: '', paymentKey: 'pk', now: NOW, newId });
    expect(retry.noop).toBe(true);
    expect(retry.payment).toBe(r1.payment);
    expect(retry.totals).toBe(r1.totals);
  });
  it('rejects bad amounts and illegal states with codes', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (e) {
        return (e as BillingError).code;
      }
    };
    const args = { invoice: issued, totals: t, existingPayments: [] as Payment[], date: TODAY, reference: '', paymentKey: 'x', now: NOW, newId };
    expect(code(() => recordPayment({ ...args, amount: '0' }))).toBe('invalid_amount');
    expect(code(() => recordPayment({ ...args, amount: 'ten' }))).toBe('invalid_amount');
    expect(code(() => recordPayment({ ...args, amount: '0.001' }))).toBe('invalid_amount');
    expect(code(() => recordPayment({ ...args, amount: '1160.01' }))).toBe('exceeds_balance');
    expect(code(() => recordPayment({ ...args, invoice: invoice(), amount: '1' }))).toBe('illegal_transition');
    expect(code(() => recordPayment({ ...args, invoice: invoice({ status: 'void' }), amount: '1' }))).toBe('illegal_transition');
  });
});

describe('voidInvoice', () => {
  it('voids issued invoices without payments only', () => {
    const lines = [line()];
    const t = totals(invoice(), lines);
    expect(voidInvoice(invoice({ status: 'issued' }), t, 'mistake', NOW)).toMatchObject({ status: 'void', voidReason: 'mistake', voidedAt: NOW });
    expect(() => voidInvoice(invoice(), t, 'x', NOW)).toThrow();
    expect(() => voidInvoice(invoice({ status: 'partially_paid' }), totals(invoice(), lines, ['5']), 'x', NOW)).toThrow();
  });
});

describe('buildLinesFromTime', () => {
  const te = (over: Partial<TimeEntry>): TimeEntry => ({
    ...base,
    id: newId(),
    projectId: 'p1',
    taskId: 'task1',
    startedAt: NOW,
    endedAt: NOW,
    minutes: 30,
    billable: true,
    source: 'manual',
    ...over,
  });
  it('groups by task, skips billed/non-billable/running and patches entries', () => {
    const entries = [
      te({ id: 'e1', minutes: 90 }),
      te({ id: 'e2', minutes: 25 }),
      te({ id: 'e3', taskId: 'task2', minutes: 60 }),
      te({ id: 'e4', invoiceLineId: 'old' }),
      te({ id: 'e5', billable: false }),
      te({ id: 'e6', endedAt: null }),
      te({ id: 'e7', taskId: null, minutes: 10 }),
      te({ id: 'e8', deletedAt: NOW }),
      te({ id: 'e9', minutes: 0 }),
      te({ id: 'e10', minutes: 5 }),
    ];
    const existing = [line({ order: 3, sourceType: 'time', sourceIds: ['e10'] })];
    const r = buildLinesFromTime({ entries, taskTitles: { task1: 'Build API', task2: 'Audit' }, rate: '80.00', invoiceId: 'inv1', workspaceId: 'ws1', existingLines: existing, now: NOW, newId });
    expect(r.lines.map((l) => [l.description, l.quantity, l.order])).toEqual([
      ['Audit', '1.000', 4],
      ['Build API', '1.917', 5],
      ['General time', '0.167', 6],
    ]);
    expect(r.lines[1]?.sourceIds).toEqual(['e1', 'e2']);
    expect(r.patches.map((p) => p.id).sort()).toEqual(['e1', 'e2', 'e3', 'e7']);
    expect(r.patches.find((p) => p.id === 'e1')?.patch.invoiceLineId).toBe(r.lines[1]?.id);
    expect(Object.fromEntries(r.skipped.map((s) => [s.id, s.reason]))).toEqual({
      e4: 'already billed',
      e5: 'not billable',
      e6: 'timer running',
      e8: 'deleted',
      e9: 'no time',
      e10: 'already billed',
    });
  });
  it('running it again after applying patches produces nothing (anti-duplication)', () => {
    const entries = [te({ id: 'a', minutes: 60 })];
    const args = { taskTitles: { task1: 'T' }, rate: '10', invoiceId: 'inv1', workspaceId: 'ws1', existingLines: [] as InvoiceLine[], now: NOW, newId };
    const r = buildLinesFromTime({ ...args, entries });
    const patched = entries.map((e) => ({ ...e, ...(r.patches.find((p) => p.id === e.id)?.patch ?? {}) }));
    const again = buildLinesFromTime({ ...args, entries: patched, existingLines: r.lines });
    expect(again.lines).toHaveLength(0);
  });
  it('minutesToHours rounds half-up to 3 places', () => {
    expect(minutesToHours(60)).toBe('1.000');
    expect(minutesToHours(1)).toBe('0.017');
    expect(minutesToHours(25)).toBe('0.417');
    expect(minutesToHours(0)).toBe('0.000');
  });
});

describe('buildLinesFromMilestones', () => {
  const node = (over: Partial<WbsNode>): WbsNode => ({
    ...base,
    id: newId(),
    projectId: 'p1',
    kind: 'deliverable',
    title: 'Design',
    order: 0,
    milestone: true,
    approved: true,
    locked: false,
    origin: 'manual',
    billingAmount: '1250',
    ...over,
  });
  it('only bills approved, unbilled milestones with an amount', () => {
    const nodes = [
      node({ id: 'm1', title: 'Design', milestoneDate: '2026-10-01' }),
      node({ id: 'm2', approved: false }),
      node({ id: 'm3', invoiceLineId: 'x' }),
      node({ id: 'm4', billingAmount: null }),
      node({ id: 'm5', milestone: false }),
      node({ id: 'm6', billingAmount: '0' }),
      node({ id: 'm7', title: 'Build', billingAmount: '2500.5', milestoneDate: '2026-11-01' }),
      node({ id: 'm8', billingAmount: 'abc' }),
    ];
    const r = buildLinesFromMilestones({ nodes, invoiceId: 'inv1', workspaceId: 'ws1', existingLines: [], now: NOW, newId });
    expect(r.lines.map((l) => [l.description, l.quantity, l.unitRate, l.sourceIds[0]])).toEqual([
      ['Milestone: Design', '1', '1250.00', 'm1'],
      ['Milestone: Build', '1', '2500.50', 'm7'],
    ]);
    expect(r.patches.map((p) => p.id)).toEqual(['m1', 'm7']);
    expect(r.skipped.map((s) => s.id).sort()).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm8']);
  });
});

describe('invoicesCsv / outstandingByCurrency', () => {
  it('exports per-invoice ISO currency rows and guards formulas', () => {
    const t = computeInvoiceTotals([line()], invoice());
    const csv = invoicesCsv([
      { invoice: { number: 'FYR-0001', currency: 'USD', issueDate: TODAY, dueDate: '2026-11-30' }, clientName: '=HYPERLINK("x")', status: 'overdue', totals: t },
      { invoice: { number: null, currency: 'KES' }, clientName: 'Acme, Ltd', status: 'draft', totals: t },
    ]);
    const rows = parseCsv(csv);
    expect(rows[0]?.[0]).toBe('Number');
    expect(rows[1]).toEqual(['FYR-0001', `'=HYPERLINK("x")`, '', 'USD', 'Overdue', TODAY, '2026-11-30', '1000.00', '0.00', '160.00', '1160.00', '0.00', '1160.00']);
    expect(rows[2]?.[1]).toBe('Acme, Ltd');
    expect(rows[2]?.[0]).toBe('(draft)');
  });
  it('subtotals outstanding balances by currency without mixing', () => {
    const t = (bal: string) => ({ subtotal: bal, discount: '0', taxableAmount: bal, tax: '0', total: bal, paid: '0', balance: bal });
    const r = outstandingByCurrency([
      { currency: 'USD', status: 'issued', totals: t('10.00') },
      { currency: 'USD', status: 'overdue', totals: t('5.50') },
      { currency: 'KES', status: 'partially_paid', totals: t('1000') },
      { currency: 'AED', status: 'paid', totals: t('0') },
      { currency: 'AED', status: 'draft', totals: t('99') },
    ]);
    expect(r).toEqual({ USD: { balance: '15.50', count: 2, overdue: 1 }, KES: { balance: '1000.00', count: 1, overdue: 0 } });
  });
});
