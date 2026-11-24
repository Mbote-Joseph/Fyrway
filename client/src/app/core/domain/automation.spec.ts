import { describe, expect, it } from 'vitest';
import type { Client, Project } from '../model/types';
import { makeProject, makeTask, makeTimeEntry } from './planning-fixtures';
import { DEFAULT_AUTOMATION, automationSettings, backupDue, digestText, nudgeKindOf, nudgeText, planNudges, staleTasks, type NudgeFacts } from './automation';
import { reconcileReminders } from './reminders';
import { uninvoicedCount, uninvoicedSentence, uninvoicedWork, type UninvoicedInput } from './uninvoiced';

const now = '2026-11-16T10:00:00.000Z';
const client = (o: Partial<Client> = {}): Client => ({ id: 'c', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, deletedAt: null, name: 'Acme', kind: 'individual', defaultCurrency: 'USD', ...o });
const project: Project = makeProject({ id: 'p', type: 'freelance', billingEnabled: true });
const done = (id: string, o = {}) => makeTask({ id, title: id, status: 'done', billable: true, projectId: 'p', clientId: 'c', completedAt: '2026-11-10T10:00:00.000Z', ...o });
const input = (o: Partial<UninvoicedInput>): UninvoicedInput => ({ tasks: [], clients: [client()], projects: [project], entries: [], lines: [], invoices: [], fallbackCurrency: 'USD', ...o });
const invoice = (status: 'draft' | 'void') => ({
  id: 'i', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, clientId: 'c', currency: 'USD' as const, status, discountPercent: '0', taxRate: '0', taxLabel: '', notes: '', paymentInstructions: '',
});
const line = { id: 'l', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, invoiceId: 'i', description: '', quantity: '1', unitRate: '1', discountPercent: '0', order: 0, sourceType: 'task' as const, sourceIds: [] };

describe('uninvoiced work', () => {
  it('lists only finished billable client work that no live invoice bills', () => {
    const self = client({ id: 'me', kind: 'self', name: 'Me' });
    const off = makeProject({ id: 'off', type: 'side', billingEnabled: false });
    const g = uninvoicedWork(input({
      clients: [client(), self], projects: [project, off],
      tasks: [
        done('yes'), done('open', { status: 'in_progress' }), done('free', { billable: false }), done('mine', { clientId: 'me' }),
        done('off', { projectId: 'off' }), done('trash', { deletedAt: now }), done('arch', { archivedAt: now }), done('draft', { invoiceLineId: 'l' }), done('cancelled', { status: 'cancelled' }),
      ],
      lines: [line], invoices: [invoice('draft')],
    }));
    expect(g.flatMap((x) => x.tasks.map((t) => t.id))).toEqual(['yes']);
  });

  it('brings work back when its invoice is voided, and not when its time is billed', () => {
    const t = done('t', { invoiceLineId: 'l' });
    expect(uninvoicedCount(uninvoicedWork(input({ tasks: [t], lines: [line], invoices: [invoice('void')] })))).toBe(1);
    const byTime = makeTimeEntry({ taskId: 'u', minutes: 60, invoiceLineId: 'l', endedAt: now });
    expect(uninvoicedCount(uninvoicedWork(input({ tasks: [done('u')], entries: [byTime], lines: [line], invoices: [invoice('draft')] })))).toBe(0);
  });

  it('estimates value at the client rate and says when a rate is missing', () => {
    const [g] = uninvoicedWork(input({ clients: [client({ hourlyRate: '80' })], tasks: [done('a', { estimateMinutes: 90 }), done('b')] }));
    expect([g.estimate, g.partial]).toEqual(['200.00', false]);
    const [h] = uninvoicedWork(input({ projects: [{ ...project, hourlyRate: null }], tasks: [done('a')] }));
    expect([h.estimate, h.partial]).toEqual([null, true]);
  });

  it('puts the longest waiting client first and summarises', () => {
    const g = uninvoicedWork(input({
      clients: [client(), client({ id: 'd', name: '~Karim' })],
      tasks: [done('a'), done('b', { clientId: 'd', completedAt: '2026-10-01T10:00:00.000Z' }), done('c')],
    }));
    expect(g.map((x) => x.client.name)).toEqual(['~Karim', 'Acme']);
    expect(uninvoicedSentence(g)).toBe('3 finished tasks not invoiced: Karim (1), Acme (2)');
  });
});

const groups = uninvoicedWork(input({ tasks: [done('Logo')] }));
const facts = (o: Partial<NudgeFacts> = {}): NudgeFacts => ({ groups, open: [], stale: 0, inbox: 0, lastBackupAt: null, hasData: false, serverBackups: false, ...o });
// Monday 23 Nov 2026, 06:00 in Nairobi.
const mon = new Date('2026-11-23T03:00:00Z');
const plan = (o: Partial<Parameters<typeof planNudges>[0]> = {}) =>
  planNudges({ settings: DEFAULT_AUTOMATION, workingDays: [1, 2, 3, 4, 5], holidays: [], timezone: 'Africa/Nairobi', now: mon, facts: facts(), workspaceId: 'w', ...o });

describe('nudges', () => {
  it('reminds about uninvoiced work every day at the chosen local time until it is invoiced', () => {
    const n = plan().filter((r) => nudgeKindOf(r.id) === 'uninvoiced');
    expect(n).toHaveLength(7);
    expect(n[0].nextFireAt).toBe('2026-11-23T07:00:00.000Z');
    expect(n[0].body).toBe('1 finished task not invoiced: Acme (1).');
    expect(plan({ facts: facts({ groups: [] }) })).toEqual([]);
  });

  it('respects working days, holidays, weekly and off', () => {
    const open = [{ title: 'Survey', dueDate: '2026-11-20', status: 'ready' as const }];
    const morning = (o = {}) => plan({ facts: facts({ groups: [], open }), ...o }).filter((r) => nudgeKindOf(r.id) === 'morning').map((r) => r.id.split(':')[2]);
    expect(morning()).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']);
    expect(morning({ holidays: ['2026-11-24'] })).not.toContain('2026-11-24');
    const weekly = automationSettings({ automation: { morning: { enabled: true, time: '08:00', frequency: 'weekly' } } });
    expect(morning({ settings: weekly })).toEqual(['2026-11-23']);
    const off = automationSettings({ automation: { morning: { enabled: false, time: '08:00', frequency: 'daily' } } });
    expect(morning({ settings: off })).toEqual([]);
  });

  it('counts for the day it fires on, not the day it was planned', () => {
    const open = [{ title: 'Report', dueDate: '2026-11-24', status: 'ready' as const }];
    expect(nudgeText('morning', facts({ open }), '2026-11-23')).toBeNull();
    expect(nudgeText('morning', facts({ open }), '2026-11-24')?.body).toBe('1 due today. Start with “Report”.');
    expect(nudgeText('morning', facts({ open }), '2026-11-25')?.body).toBe('1 overdue task. Start with “Report”.');
    expect(nudgeText('evening', facts({ open, stale: 2, inbox: 1 }), '2026-11-25')?.body).toBe('1 due or overdue, 2 without an update and 1 in your Inbox. Mark what’s done and move the rest.');
  });

  it('reports last week’s average every morning, even when nothing is due', () => {
    const open = [{ title: 'Report', dueDate: '2026-11-24', status: 'ready' as const }];
    const week = () => ({ lastWeek: 12, lastAverage: 2.4 });
    const said = 'Last week: 12 tasks finished, an average of 2.4 a working day.';
    expect(nudgeText('morning', facts({ open, week }), '2026-11-24')?.body).toBe(`1 due today. Start with “Report”. ${said}`);
    expect(nudgeText('morning', facts({ week }), '2026-11-24')?.body).toBe(`Nothing is due. ${said}`);
    const none = () => ({ lastWeek: 0, lastAverage: 0 });
    expect(nudgeText('morning', facts({ week: none }), '2026-11-24')).toBeNull();
    expect(nudgeText('morning', facts({ open, week: none }), '2026-11-24')?.body).toContain('No tasks finished last week.');
  });

  it('replaces the queued text when it changes and cancels when nothing is left', () => {
    const run = (reminders: ReturnType<typeof plan>, pending: { osId: number; key?: string; at?: string }[]) =>
      reconcileReminders({ reminders, pending, now: mon, privacyMode: false });
    const first = run(plan({ days: 1 }), []);
    expect(first.schedule).toHaveLength(1);
    const pending = first.schedule.map((s) => ({ osId: s.osId, key: s.key, at: s.at }));
    expect(run(plan({ days: 1 }), pending)).toMatchObject({ schedule: [], cancel: [] });
    const two = uninvoicedWork(input({ tasks: [done('Logo'), done('Copy')] }));
    const changed = run(plan({ days: 1, facts: facts({ groups: two }) }), pending);
    expect([changed.schedule.length, changed.cancel]).toEqual([1, [pending[0].osId]]);
    expect(run(plan({ days: 1, facts: facts({ groups: [] }) }), pending).cancel).toEqual([pending[0].osId]);
  });

  it('never cancels or re-announces one that is firing right now', () => {
    const before = reconcileReminders({ reminders: plan({ days: 1 }), pending: [], now: mon, privacyMode: false });
    const pending = before.schedule.map((s) => ({ osId: s.osId, key: s.key, at: s.at }));
    const late = new Date('2026-11-23T07:05:00Z');
    const r = reconcileReminders({ reminders: plan({ days: 1, now: late }), pending, now: late, privacyMode: false });
    expect(r).toMatchObject({ cancel: [], schedule: [], missed: [] });
  });

  it('reminds about backups when one is due and stays quiet when the server sends them', () => {
    const b = (o: Partial<NudgeFacts>) => plan({ facts: facts({ groups: [], hasData: true, ...o }) }).filter((r) => nudgeKindOf(r.id) === 'backup').map((r) => r.nextFireAt);
    expect(b({})).toEqual(['2026-11-23T17:00:00.000Z']);
    expect(b({ lastBackupAt: '2026-11-22T17:00:00.000Z' })).toEqual(['2026-11-29T17:00:00.000Z']);
    expect(b({ serverBackups: true })).toEqual([]);
    expect(b({ hasData: false })).toEqual([]);
    expect(backupDue(null, 'weekly', mon)).toBe(true);
    expect(backupDue('2026-11-17T03:00:00Z', 'weekly', mon)).toBe(false);
    expect(backupDue('2026-11-10T03:00:00Z', 'weekly', mon)).toBe(true);
  });
});

describe('settings and summary', () => {
  it('fills defaults and drops bad values', () => {
    expect(automationSettings(undefined)).toEqual(DEFAULT_AUTOMATION);
    const s = automationSettings({ automation: { phone: '0712', morning: { enabled: true, time: '25:99', frequency: 'hourly' as never } } });
    expect([s.phone, s.morning.time, s.morning.frequency]).toEqual(['', '08:00', 'working_days']);
  });

  it('finds started tasks nobody has touched', () => {
    const t = (id: string, updatedAt: string, o = {}) => makeTask({ id, status: 'in_progress', updatedAt, ...o });
    const list = [t('old', '2026-11-18T00:00:00Z'), t('new', '2026-11-22T00:00:00Z'), t('blocked', '2026-11-01T00:00:00Z', { blocked: true }), t('ready', '2026-11-01T00:00:00Z', { status: 'ready' })];
    expect(staleTasks(list, mon).map((x) => x.id)).toEqual(['old']);
  });

  it('writes a bounded summary that fits a WhatsApp link', () => {
    const open = Array.from({ length: 40 }, (_, i) => ({ title: `Task number ${i} with quite a long descriptive title that goes on and on`, dueDate: i % 2 ? '2026-11-23' : '2026-11-01', status: 'ready' as const, blocked: i < 2, clientName: 'A client with a very long name indeed' }));
    const text = digestText({ greeting: 'Good morning', name: 'Joseph', date: 'Mon 23 Nov', today: '2026-11-23', open, groups, owed: ['KES 12,000.00'], lastWeek: 'Last week: 12 tasks finished, an average of 2.4 a working day.' });
    expect(text).toContain('an average of 2.4 a working day');
    expect(text).toContain('Good morning Joseph, your Fyrway plan for Mon 23 Nov:');
    expect(text).toContain('*Overdue (20)*');
    expect(text).toContain('… and 16 more');
    expect(text).toContain('*Not invoiced (1)*\n• Acme: 1 task');
    expect(`https://wa.me/254712345678?text=${encodeURIComponent(text)}`.length).toBeLessThan(2048);
    expect(digestText({ greeting: 'Hello', name: '', date: 'x', today: '2026-11-23', open: [], groups: [], owed: [] })).toContain('Nothing is due');
  });
});
