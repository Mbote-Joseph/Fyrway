import { Injectable, inject, signal } from '@angular/core';
import { StoreService, type NewRecord } from '../data/store.service';
import { fallbackTaskClientId, projectDefaults, taskDefaults, PROJECT_COLORS } from '../data/defaults';
import { newId } from '../data/ids';
import { buildReminders } from '../domain/reminders';
import { issueLocally } from '../domain/invoice';
import type {
  CurrencyCode,
  EntityMap,
  EntityType,
  Invoice,
  InvoiceLine,
  Project,
  ProjectType,
  Task,
  TaskStatus,
} from '../model/types';

export type DemoIds = Partial<Record<EntityType, string[]>>;

export const demoKey = (workspaceId: string) => `demo:ids:${workspaceId}`;

/** Merge id lists (pure; used to track demo records across loads). */
export function mergeDemoIds(a: DemoIds, b: DemoIds): DemoIds {
  const out: DemoIds = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<EntityType>) {
    out[k] = [...new Set([...(a[k] ?? []), ...(b[k] ?? [])])];
  }
  return out;
}

export function parseDemoIds(raw: string | null): DemoIds {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as DemoIds) : {};
  } catch {
    return {};
  }
}

export function countDemoIds(ids: DemoIds): number {
  return Object.values(ids).reduce((s, l) => s + (l?.length ?? 0), 0);
}

/** Local calendar date offset from `base` (YYYY-MM-DD). */
export function shiftDate(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

interface DemoProjectSpec {
  type: ProjectType;
  name: string;
  objective: string;
  currency: CurrencyCode;
  rate?: string;
  client?: number;
  /** WBS phase the tasks belong to, with a milestone `milestoneDue` days from today. */
  phase: string;
  milestoneDue: number;
  /** `client` = index into CLIENTS for a task that is for another client than the project's default. */
  tasks: { title: string; status: TaskStatus; due: number; est: number; blocked?: string; workType?: 'planned' | 'unplanned'; client?: number }[];
}

const CLIENTS: {
  name: string; email: string; phone: string; currency: CurrencyCode; address: string; kind?: 'individual' | 'group'; rate?: string; members?: { name: string; role: string; email: string; phone: string }[];
}[] = [
  {
    name: 'Northwind Studio (demo)', email: 'billing@northwind.example', phone: '+12025550141', currency: 'USD' as CurrencyCode, address: '12 Harbour Road, Portland', kind: 'group',
    members: [
      { name: 'Dana Reyes', role: 'Product owner', email: 'dana@northwind.example', phone: '+12025550142' },
      { name: 'Sam Okafor', role: 'Marketing lead', email: 'sam@northwind.example', phone: '+12025550143' },
    ],
  },
  { name: 'Desert Bloom Trading (demo)', email: 'accounts@desertbloom.example', phone: '+12025550144', currency: 'AED' as CurrencyCode, address: 'Office 4, Business Bay, Dubai' },
  { name: 'Savanna Analytics (demo)', email: 'finance@savanna.example', phone: '+12025550145', currency: 'KES' as CurrencyCode, address: 'Westlands, Nairobi', kind: 'group' },
  { name: 'Leila Haddad (demo)', email: 'leila@haddad.example', phone: '+12025550146', currency: 'USD' as CurrencyCode, address: 'Remote', kind: 'individual', rate: '95.00' },
];

const PROJECTS: DemoProjectSpec[] = [
  {
    type: 'freelance', name: 'Website redesign for Northwind', phase: 'Design and build', milestoneDue: 12, objective: 'Ship a faster marketing site with a new booking flow.',
    currency: 'USD', rate: '85.00', client: 0,
    tasks: [
      { title: 'Kick-off workshop', status: 'done', due: -14, est: 120 },
      { title: 'Wireframes for booking flow', status: 'done', due: -7, est: 480 },
      { title: 'Visual design system', status: 'in_progress', due: 3, est: 600 },
      { title: 'Build booking flow', status: 'ready', due: 10, est: 900 },
      { title: 'Content migration', status: 'backlog', due: 14, est: 300, blocked: 'Waiting for copy from the client' },
      { title: 'Fix contact form outage', status: 'in_review', due: 1, est: 60, workType: 'unplanned' },
      { title: 'Portfolio page for Leila', status: 'done', due: -2, est: 180, client: 3 },
    ],
  },
  {
    type: 'freelance', name: 'Inventory dashboard for Desert Bloom', phase: 'Prototype', milestoneDue: 6, objective: 'Daily stock visibility for three warehouses.',
    currency: 'AED', rate: '300.00', client: 1,
    tasks: [
      { title: 'Data source audit', status: 'done', due: -5, est: 240 },
      { title: 'Dashboard prototype', status: 'in_progress', due: 4, est: 480 },
    ],
  },
  {
    type: 'freelance', name: 'Survey analysis for Savanna', phase: 'Analysis', milestoneDue: 8, objective: 'Clean and analyse the 2026 customer survey.',
    currency: 'KES', rate: '6500.00', client: 2,
    tasks: [
      { title: 'Clean survey dataset', status: 'done', due: -3, est: 300 },
      { title: 'Regression analysis', status: 'in_progress', due: 5, est: 420 },
    ],
  },
  {
    type: 'thesis', name: 'MSc thesis: urban heat islands', phase: 'Literature review and methodology', milestoneDue: 24, objective: 'Submit the thesis by the faculty deadline.', currency: 'USD',
    tasks: [
      { title: 'Send proposal revisions to supervisor', status: 'ready', due: -1, est: 90 },
      { title: 'Literature review', status: 'in_progress', due: 2, est: 1200 },
      { title: 'Dataset access request', status: 'ready', due: 6, est: 60, blocked: 'Blocked until dataset access is approved' },
      { title: 'Methodology chapter', status: 'backlog', due: 21, est: 1500 },
    ],
  },
  {
    type: 'senior', name: 'Senior project: campus navigation app', phase: 'Implementation', milestoneDue: 14, objective: 'Deliver a working prototype and final report.', currency: 'USD',
    tasks: [
      { title: 'Requirements review with advisor', status: 'done', due: -10, est: 90 },
      { title: 'Indoor map prototype', status: 'in_progress', due: 7, est: 900 },
      { title: 'Usability test plan', status: 'backlog', due: 12, est: 240 },
    ],
  },
  {
    type: 'side', name: 'Side project: recipe planner', phase: 'First release', milestoneDue: 10, objective: 'Publish a small meal-planning web app.', currency: 'USD',
    tasks: [
      { title: 'Pick a hosting provider', status: 'done', due: -2, est: 60 },
      { title: 'Shopping list export', status: 'ready', due: 9, est: 180 },
    ],
  },
  {
    type: 'personal', name: 'Personal: home move', phase: 'Moving week', milestoneDue: 9, objective: 'Move flats without missing anything.', currency: 'USD',
    tasks: [
      { title: 'Book movers', status: 'done', due: -4, est: 30 },
      { title: 'Change address with the bank', status: 'ready', due: 3, est: 20 },
      { title: 'Pack the kitchen', status: 'backlog', due: 8, est: 180 },
    ],
  },
];

/**
 * Opt-in synthetic demo data (Settings → Data). Every created record id is
 * tracked in kv `demo:ids:<workspaceId>` so removal is complete, and records
 * whose type has a `demo` field are flagged `demo: true`.
 */
@Injectable({ providedIn: 'root' })
export class DemoDataService {
  private readonly store = inject(StoreService);
  readonly count = signal(0);

  async refresh(): Promise<number> {
    const ids = parseDemoIds(await this.store.kvGet(demoKey(this.store.activeWorkspaceId())));
    const n = countDemoIds(ids);
    this.count.set(n);
    return n;
  }

  async load(): Promise<number> {
    const ws = this.store.workspace();
    if (!ws) throw new Error('No active workspace.');
    const created: DemoIds = {};
    const mk = <E extends EntityType>(entity: E, data: NewRecord<E>): EntityMap[E] => {
      const rec = this.store.create(entity, data);
      const list: string[] = created[entity] ?? (created[entity] = []);
      list.push(rec.id);
      return rec;
    };
    const now = new Date();
    const nowIso = now.toISOString();
    const today = nowIso.slice(0, 10);
    const tz = ws.settings.timezone || 'UTC';

    this.store.transaction(() => {
      const clients = CLIENTS.map((c) =>
        mk('client', {
          name: c.name, kind: c.kind ?? 'individual', email: c.email, address: c.address, defaultCurrency: c.currency, hourlyRate: c.rate ?? null,
          members: (c.members ?? []).map((m) => ({ ...m, id: newId() })), notes: 'Synthetic demo client (fictional 555-01xx phone number).', phone: c.phone, taxId: '',
        }),
      );
      PROJECTS.forEach((spec, pi) => {
        const project = mk('project', {
          ...projectDefaults(spec.type),
          name: spec.name,
          objective: spec.objective,
          scope: 'Demo scope.',
          reviewCriteria: 'Reviewed with the stakeholder.',
          currency: spec.currency,
          hourlyRate: spec.rate ?? null,
          billingEnabled: spec.type === 'freelance',
          clientId: spec.client !== undefined ? clients[spec.client]?.id ?? null : null,
          color: PROJECT_COLORS[pi % PROJECT_COLORS.length] ?? '#FF755F',
          plannedStart: shiftDate(today, -21),
          plannedEnd: shiftDate(today, 30),
          demo: true,
        } as NewRecord<'project'>) as Project;
        const phase = mk('wbs_node', {
          projectId: project.id,
          parentId: null,
          kind: 'phase',
          title: spec.phase,
          order: 0,
          milestone: true,
          milestoneDate: shiftDate(today, spec.milestoneDue),
          approved: false,
          locked: false,
          origin: 'template',
        });
        const tasks: Task[] = spec.tasks.map((t, ti) =>
          mk('task', {
            // Tasks are for the project's default client unless the spec names another; own-work projects → "Me".
            ...taskDefaults(project.id, t.client !== undefined ? clients[t.client]!.id : fallbackTaskClientId(project, project.workspaceId)),
            wbsNodeId: phase.id,
            title: t.title,
            status: t.status,
            dueDate: shiftDate(today, t.due),
            startDate: shiftDate(today, t.due - 3),
            estimateMinutes: t.est,
            workType: t.workType ?? 'planned',
            blocked: !!t.blocked,
            blockedReason: t.blocked ?? null,
            blockedSince: t.blocked ? nowIso : null,
            startedAt: t.status === 'backlog' || t.status === 'ready' ? null : shiftDate(today, t.due - 4) + 'T09:00:00.000Z',
            completedAt: t.status === 'done' ? shiftDate(today, t.due) + 'T16:00:00.000Z' : null,
            progress: t.status === 'done' ? 100 : t.status === 'in_progress' ? 40 : 0,
            billable: spec.type === 'freelance',
            order: ti,
            demo: true,
          } as NewRecord<'task'>),
        );
        // Finish-to-start chain between consecutive tasks.
        for (let i = 1; i < tasks.length; i++) {
          mk('dependency', { projectId: project.id, predecessorId: tasks[i - 1]!.id, successorId: tasks[i]!.id, type: 'FS', lagDays: 0 });
        }
        mk('requirement', {
          projectId: project.id,
          ref: 'REQ-001',
          title: `${spec.name.split(':').pop()?.trim()} meets its objective`,
          description: spec.objective,
          source: 'Demo brief',
          priority: 'must',
          acceptanceCriteria: ['Stakeholder signs off'],
          reviewStatus: 'approved',
          origin: 'manual',
          approvedAt: nowIso,
        });
        mk('note', {
          projectId: project.id,
          kind: pi % 2 ? 'sticky' : 'text',
          title: 'Kick-off notes',
          body: `Goals for ${spec.name}. ${spec.objective}`,
          color: 'glow',
          tags: ['demo'],
          pinned: pi === 0,
          linkedTaskIds: [],
          attachmentIds: [],
          rev: 1,
          demo: true,
        } as NewRecord<'note'>);
        const open = tasks.find((t) => t.status !== 'done' && t.dueDate);
        if (open?.dueDate) {
          for (const r of buildReminders({
            target: { type: 'task', id: open.id, title: open.title, anchorAt: `${open.dueDate}T09:00:00.000Z`, timezone: tz },
            offsets: [60],
            mode: 'notification',
            sound: true,
            workspaceId: ws.id,
            now: nowIso,
            newId,
          })) {
            mk('reminder', r);
          }
        }
        if (spec.type === 'freelance') {
          for (const t of tasks.filter((x) => x.status === 'done' || x.status === 'in_progress')) {
            const start = `${t.startDate ?? today}T09:00:00.000Z`;
            mk('time_entry', {
              projectId: project.id,
              taskId: t.id,
              startedAt: start,
              endedAt: new Date(Date.parse(start) + 150 * 60_000).toISOString(),
              minutes: 150,
              note: 'Demo work session',
              billable: true,
              source: 'manual',
              invoiceLineId: null,
            });
          }
          this.demoInvoice(mk, ws, project, clients[spec.client ?? 0]!, pi === 0, today, nowIso);
        }
      });
    });
    const key = demoKey(ws.id);
    const merged = mergeDemoIds(parseDemoIds(await this.store.kvGet(key)), created);
    await this.store.kvSet(key, JSON.stringify(merged));
    await this.store.flush();
    this.count.set(countDemoIds(merged));
    return countDemoIds(created);
  }

  /** One invoice per currency; the first is issued from a separate DEMO series so the real one is untouched. */
  private demoInvoice(
    mk: <E extends EntityType>(entity: E, data: NewRecord<E>) => EntityMap[E],
    ws: NonNullable<ReturnType<StoreService['workspace']>>,
    project: Project,
    client: EntityMap['client'],
    issue: boolean,
    today: string,
    nowIso: string,
  ) {
    const inv = mk('invoice', {
      clientId: client.id,
      projectId: project.id,
      number: null,
      currency: project.currency,
      status: 'draft',
      issueDate: shiftDate(today, -10),
      dueDate: shiftDate(today, issue ? 20 : 4),
      discountPercent: '0',
      taxRate: project.currency === 'KES' ? '16' : project.currency === 'AED' ? '5' : '0',
      taxLabel: project.currency === 'KES' || project.currency === 'AED' ? 'VAT' : 'Tax',
      notes: 'Demo invoice — synthetic data.',
      paymentInstructions: 'Bank transfer (demo details).',
    } as NewRecord<'invoice'>) as Invoice;
    const lines: InvoiceLine[] = [
      mk('invoice_line', { invoiceId: inv.id, description: 'Design and build work', quantity: '10', unitRate: project.hourlyRate ?? '100.00', discountPercent: '0', order: 0, sourceType: 'manual', sourceIds: [] }),
      mk('invoice_line', { invoiceId: inv.id, description: 'Project management', quantity: '2.5', unitRate: project.hourlyRate ?? '100.00', discountPercent: '10', order: 1, sourceType: 'manual', sourceIds: [] }),
    ];
    if (!issue || ws.mode !== 'local') return;
    const res = issueLocally({
      invoice: inv,
      lines,
      client,
      workspace: { ...ws, localInvoiceSeq: 0, issuer: { ...ws.issuer, invoicePrefix: 'DEMO', businessName: ws.issuer.businessName || 'Your business (demo)' } },
      project,
      today,
      now: nowIso,
      idempotencyKey: newId(),
    });
    this.store.update('invoice', inv.id, res.invoicePatch);
    const half = res.invoicePatch.totalsSnapshot ? (Number(res.invoicePatch.totalsSnapshot.total) / 2).toFixed(2) : '100.00';
    mk('payment', { invoiceId: inv.id, date: today, amount: half, reference: 'DEMO-TRANSFER-1', paymentKey: newId() });
    this.store.update('invoice', inv.id, { status: 'partially_paid' });
  }

  /** Remove every tracked demo record (and the activity events about them). */
  async remove(): Promise<number> {
    const wsId = this.store.activeWorkspaceId();
    const key = demoKey(wsId);
    const ids = parseDemoIds(await this.store.kvGet(key));
    const all = new Set(Object.values(ids).flat());
    // Also catch records flagged demo but not tracked (e.g. restored from a backup).
    for (const e of ['project', 'task', 'note'] as const)
      for (const r of this.store.snapshot(e))
        if (r.workspaceId === wsId && (r as { demo?: boolean }).demo) {
          (ids[e] ??= []).push(r.id);
          all.add(r.id);
        }
    let n = 0;
    this.store.transaction(() => {
      const synced = this.store.workspace()?.mode === 'synced';
      for (const [entity, list] of Object.entries(ids) as [EntityType, string[]][]) {
        for (const id of new Set(list)) {
          if (!this.store.get(entity, id)) continue;
          // In a synced workspace the soft delete queues a tombstone for other devices.
          if (synced) this.store.remove(entity, id);
          this.store.purge(entity, id);
          n++;
        }
      }
      for (const ev of this.store.snapshot('event'))
        if (ev.workspaceId === wsId && all.has(ev.entityId)) this.store.purge('event', ev.id);
    });
    await this.store.kvSet(key, '{}');
    await this.store.flush();
    this.count.set(0);
    return n;
  }
}
