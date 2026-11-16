import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { StoreService } from '../../../core/data/store.service';
import { PLATFORM } from '../../../core/platform/platform';
import { newId, nowIso } from '../../../core/data/ids';
import { taskDefaults } from '../../../core/data/defaults';
import type { Task, WbsKind, WbsNode } from '../../../core/model/types';
import {
  FlatWbsRow,
  UNASSIGNED_GROUP_ID,
  WbsProposal,
  WbsTreeNode,
  allWbsIds,
  buildWbsTree,
  flattenWbs,
  generateWbsProposal,
  reorderSibling,
  wbsCsv,
} from '../../../core/domain/wbs';
import { tablePdf } from '../../../core/domain/export';
import { canBillProject } from '../../../core/domain/invoice';
import { formatMoney, isValidDecimal, minorDigits, normalizeDecimal, parseDecimal } from '../../../core/domain/money';
import { ReminderEditorComponent } from '../../reminders/reminder-editor.component';
import { ToastService } from '../../../shared/ui/toast.service';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { StatusChipComponent } from '../../../shared/ui/status-chip.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { formatDate, formatMinutes } from '../../../shared/util/format';
import { ProjectContext } from '../project-context';
import { slug } from '../project-ui';

const KIND_LABEL: Record<WbsTreeNode['kind'], string> = {
  phase: 'Phase',
  deliverable: 'Deliverable',
  work_package: 'Work package',
  task: 'Task',
};

/** Work breakdown structure: outline codes, roll-ups, inline edits, non-drag reordering, generator, exports. */
@Component({
  selector: 'fy-project-wbs',
  imports: [EmptyStateComponent, StatusChipComponent, IconComponent, ReminderEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './wbs.tab.html',
  styleUrl: './wbs.tab.scss',
})
export class ProjectWbsTab {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly ctx = inject(ProjectContext);
  protected readonly kindLabel = KIND_LABEL;
  protected readonly formatDate = formatDate;
  protected readonly formatMinutes = formatMinutes;
  protected readonly UNASSIGNED = UNASSIGNED_GROUP_ID;

  private readonly genDlg = viewChild<ElementRef<HTMLDialogElement>>('genDlg');
  private readonly remDlg = viewChild<ElementRef<HTMLDialogElement>>('remDlg');

  /** Milestone billing controls only for billable (non-personal, billing-enabled) projects. */
  protected readonly billable = computed(() => {
    const p = this.ctx.project();
    return !!p && canBillProject(p).ok;
  });
  protected readonly currency = computed(() => this.ctx.project()?.currency ?? 'USD');

  protected readonly tree = computed(() => buildWbsTree(this.ctx.id(), this.ctx.nodes(), this.ctx.tasks()));
  /** Collapsed ids (so new nodes start expanded). */
  protected readonly collapsed = signal<Set<string>>(new Set());
  protected readonly rows = computed<FlatWbsRow[]>(() => {
    const all = allWbsIds(this.tree());
    const c = this.collapsed();
    for (const id of c) all.delete(id);
    return flattenWbs(this.tree(), all);
  });
  protected readonly counts = computed(() => {
    let nodes = 0;
    let tasks = 0;
    const walk = (l: WbsTreeNode[]) =>
      l.forEach((n) => {
        if (n.kind === 'task') tasks++;
        else if (!n.synthetic) nodes++;
        walk(n.children);
      });
    walk(this.tree());
    return { nodes, tasks };
  });

  protected toggle(id: string) {
    this.collapsed.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  protected expandAll() {
    this.collapsed.set(new Set());
  }
  protected collapseAll() {
    const ids = new Set<string>();
    const walk = (l: WbsTreeNode[]) => l.forEach((n) => (n.children.length && ids.add(n.id), walk(n.children)));
    walk(this.tree());
    this.collapsed.set(ids);
  }

  protected short(d: string | null | undefined) {
    if (!d) return '—';
    const [y, m, day] = d.split('-').map(Number) as [number, number, number];
    return new Date(y, m - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  protected isTask(n: WbsTreeNode) {
    return n.kind === 'task';
  }
  protected task(n: WbsTreeNode) {
    return n.ref as Task;
  }

  // ------------------------------------------------------------------ edits

  protected rename(n: WbsTreeNode, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const title = input.value.trim();
    if (!title) {
      input.value = n.title;
      this.toast.error('A title is required.');
      return;
    }
    if (title === n.title) return;
    if (n.kind === 'task') this.store.update('task', n.id, { title });
    else if (!n.synthetic) this.store.update('wbs_node', n.id, { title, locked: true });
  }

  /** Siblings sharing the same parent and record type as `n`. */
  private siblings(n: WbsTreeNode): { entity: 'task' | 'wbs_node'; items: { id: string; order: number }[] } {
    if (n.kind === 'task') {
      const t = n.ref as Task;
      const items = this.ctx
        .tasks()
        .filter((x) => (t.parentTaskId ? x.parentTaskId === t.parentTaskId : !x.parentTaskId && (x.wbsNodeId ?? null) === (t.wbsNodeId ?? null)));
      return { entity: 'task', items };
    }
    const node = n.ref as WbsNode;
    return { entity: 'wbs_node', items: this.ctx.nodes().filter((x) => (x.parentId ?? null) === (node.parentId ?? null)) };
  }

  /** Position among same-type siblings, precomputed once per tree (keeps the template O(n)). */
  private readonly siblingPos = computed(() => {
    const m = new Map<string, { up: boolean; down: boolean }>();
    const walk = (list: WbsTreeNode[]) => {
      const groups = list.filter((c) => c.kind !== 'task' && !c.synthetic);
      const tasks = list.filter((c) => c.kind === 'task');
      for (const g of [groups, tasks]) g.forEach((c, i) => m.set(c.id, { up: i > 0, down: i < g.length - 1 }));
      list.forEach((c) => walk(c.children));
    };
    walk(this.tree());
    return m;
  });

  protected canMove(n: WbsTreeNode, dir: 'up' | 'down') {
    const p = this.siblingPos().get(n.id);
    return !!p && (dir === 'up' ? p.up : p.down);
  }

  protected move(n: WbsTreeNode, dir: 'up' | 'down') {
    if (!this.canMove(n, dir)) return;
    const { entity, items } = this.siblings(n);
    const next = reorderSibling(items, n.id, dir);
    const current = new Map(items.map((x) => [x.id, x.order]));
    this.store.transaction(() => {
      for (const o of next) if (current.get(o.id) !== o.order) this.store.update(entity, o.id, { order: o.order });
    });
    // keep focus on the moved row's button for keyboard users
    queueMicrotask(() => document.getElementById(`wbs-title-${n.id}`)?.focus());
  }

  protected onRowKey(n: WbsTreeNode, e: KeyboardEvent) {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      this.move(n, e.key === 'ArrowUp' ? 'up' : 'down');
    } else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && n.children.length) {
      e.preventDefault();
      const isCollapsed = this.collapsed().has(n.id);
      if ((e.key === 'ArrowLeft') !== isCollapsed) this.toggle(n.id);
    }
  }

  protected async addRoot(kind: WbsKind) {
    const title = await this.confirm.prompt(`Add ${KIND_LABEL[kind].toLowerCase()}`, 'Title');
    if (!title?.trim()) return;
    const order = this.ctx.nodes().filter((n) => !n.parentId).reduce((m, n) => Math.max(m, n.order + 1), 0);
    this.store.create('wbs_node', newNode(this.ctx.id(), kind, title.trim(), null, order));
    this.toast.success(`${KIND_LABEL[kind]} added.`);
  }

  protected async addChild(n: WbsTreeNode, ev: Event) {
    const sel = ev.target as HTMLSelectElement;
    const kind = sel.value as WbsKind | 'task' | '';
    sel.value = '';
    if (!kind) return;
    const title = await this.confirm.prompt(`Add ${KIND_LABEL[kind].toLowerCase()} under “${n.title}”`, 'Title');
    if (!title?.trim()) return;
    if (kind === 'task') {
      const parentTask = n.kind === 'task' ? (n.ref as Task) : null;
      const wbsNodeId = parentTask ? parentTask.wbsNodeId ?? null : n.synthetic ? null : n.id;
      const p = this.ctx.project();
      this.store.create('task', {
        ...taskDefaults(this.ctx.id()),
        title: title.trim(),
        wbsNodeId,
        parentTaskId: parentTask?.id ?? null,
        billable: !!p?.billingEnabled,
        order: this.ctx.tasks().reduce((m, t) => Math.max(m, t.order + 1), 0),
      });
    } else {
      const order = this.ctx.nodes().filter((x) => x.parentId === n.id).reduce((m, x) => Math.max(m, x.order + 1), 0);
      this.store.create('wbs_node', newNode(this.ctx.id(), kind, title.trim(), n.id, order));
    }
    this.collapsed.update((s) => {
      const c = new Set(s);
      c.delete(n.id);
      return c;
    });
    this.toast.success(`${KIND_LABEL[kind]} added.`);
  }

  protected async remove(n: WbsTreeNode) {
    if (n.synthetic) return;
    const nodeIds: string[] = [];
    const taskIds: string[] = [];
    const walk = (x: WbsTreeNode) => {
      if (x.kind === 'task') taskIds.push(x.id);
      else nodeIds.push(x.id);
      x.children.forEach(walk);
    };
    walk(n);
    const extra = nodeIds.length + taskIds.length - 1;
    const ok = await this.confirm.confirm(
      `Delete “${n.title}”?`,
      extra > 0 ? `This also moves ${extra} item${extra === 1 ? '' : 's'} under it to Trash. You can undo right after.` : 'You can undo right after.',
      { danger: true, confirmLabel: 'Move to Trash' },
    );
    if (!ok) return;
    this.store.transaction(() => {
      taskIds.forEach((id) => this.store.remove('task', id));
      nodeIds.forEach((id) => this.store.remove('wbs_node', id));
    });
    this.toast.success('Moved to Trash.', {
      label: 'Undo',
      run: () =>
        this.store.transaction(() => {
          nodeIds.forEach((id) => this.store.restore('wbs_node', id));
          taskIds.forEach((id) => this.store.restore('task', id));
        }),
    });
  }

  protected toggleMilestone(n: WbsTreeNode) {
    const node = n.ref as WbsNode;
    this.store.update('wbs_node', node.id, { milestone: !node.milestone, locked: true });
  }
  protected setMilestoneDate(n: WbsTreeNode, ev: Event) {
    this.store.update('wbs_node', n.id, { milestoneDate: (ev.target as HTMLInputElement).value || null, locked: true });
  }

  protected node(n: WbsTreeNode) {
    return n.ref as WbsNode;
  }
  protected toggleApproved(n: WbsTreeNode, ev: Event) {
    const node = n.ref as WbsNode;
    const input = ev.target as HTMLInputElement;
    if (node.invoiceLineId) {
      input.checked = node.approved;
      this.toast.error(`“${node.title}” is already invoiced and can't be changed.`);
      return;
    }
    const approved = input.checked;
    this.store.update('wbs_node', node.id, { approved, approvedAt: approved ? nowIso() : null, locked: true });
    this.toast.success(approved ? `Milestone “${node.title}” approved for billing.` : `Approval removed from “${node.title}”.`);
  }
  protected setBillingAmount(n: WbsTreeNode, ev: Event) {
    const node = n.ref as WbsNode;
    const input = ev.target as HTMLInputElement;
    const raw = input.value.trim().replace(/,/g, '');
    if (node.invoiceLineId) {
      input.value = node.billingAmount ?? '';
      return;
    }
    if (!raw) {
      if (node.billingAmount) this.store.update('wbs_node', node.id, { billingAmount: null, locked: true });
      return;
    }
    const scale = minorDigits(this.currency());
    if (!isValidDecimal(raw) || parseDecimal(raw, scale) < 0n) {
      input.value = node.billingAmount ?? '';
      this.toast.error('Enter the billing amount as a number, for example 1250.00.');
      return;
    }
    const billingAmount = normalizeDecimal(raw, scale);
    input.value = billingAmount;
    if (billingAmount !== node.billingAmount) this.store.update('wbs_node', node.id, { billingAmount, locked: true });
  }
  protected money(v: string | null | undefined) {
    return v ? formatMoney(v, this.currency()) : '';
  }

  /** Milestone whose reminders dialog is open. */
  protected readonly reminderNode = signal<WbsNode | null>(null);
  protected openReminders(n: WbsTreeNode) {
    this.reminderNode.set(n.ref as WbsNode);
    queueMicrotask(() => this.remDlg()?.nativeElement.showModal());
  }
  protected closeReminders() {
    this.remDlg()?.nativeElement.close();
  }

  // ------------------------------------------------------------------ generator

  protected readonly proposal = signal<WbsProposal | null>(null);
  protected readonly proposalRows = computed(() => {
    const p = this.proposal();
    if (!p) return [];
    const titles = new Map<string, string>([...this.ctx.nodes(), ...p.nodes].map((n) => [n.id, n.title]));
    return [
      ...p.nodes.map((n) => ({ id: n.id, type: KIND_LABEL[n.kind], title: n.title, parent: n.parentId ? titles.get(n.parentId) ?? '' : 'Top level', missing: p.missing[n.id] ?? [] })),
      ...p.tasks.map((t) => ({ id: t.id, type: 'Task', title: t.title, parent: titles.get(t.wbsNodeId ?? '') ?? '', missing: p.missing[t.id] ?? [] })),
    ];
  });

  protected generate() {
    const project = this.ctx.project();
    if (!project) return;
    this.proposal.set(
      generateWbsProposal({
        project,
        requirements: this.ctx.requirements(),
        nodes: this.ctx.nodes(),
        tasks: this.ctx.tasks(),
        traceLinks: this.ctx.links(),
        now: new Date().toISOString(),
        newId: () => newId(),
      }),
    );
    this.genDlg()?.nativeElement.showModal();
  }

  protected applyProposal() {
    const p = this.proposal();
    if (!p) return;
    this.store.transaction(() => {
      for (const n of p.nodes) this.store.create('wbs_node', n);
      for (const t of p.tasks) this.store.create('task', t);
      for (const l of p.traceLinks) this.store.create('trace_link', l);
    });
    this.genDlg()?.nativeElement.close();
    this.toast.success(`Added ${p.nodes.length} nodes and ${p.tasks.length} tasks to the WBS.`);
    this.proposal.set(null);
    this.expandAll();
  }
  protected closeProposal() {
    this.genDlg()?.nativeElement.close();
    this.proposal.set(null);
  }

  // ------------------------------------------------------------------ export

  private flatAll() {
    return flattenWbs(this.tree(), allWbsIds(this.tree()));
  }
  private exportRows() {
    return this.flatAll().map(({ node: n }) => [
      n.code,
      KIND_LABEL[n.kind],
      `${'  '.repeat(n.depth)}${n.title}`,
      `${n.progress}%`,
      n.estimateMinutes ? formatMinutes(n.estimateMinutes) : '',
      n.start ?? '',
      n.finish ?? '',
      n.missing.join(', '),
    ]);
  }
  protected async exportCsv() {
    await this.platform.files.save(`${slug(this.ctx.project()?.name)}-wbs.csv`, 'text/csv', wbsCsv(this.tree()));
    this.toast.success('WBS CSV exported.');
  }
  protected async exportPdf() {
    const p = this.ctx.project();
    const bytes = tablePdf({
      title: `${p?.name ?? 'Project'} — work breakdown structure`,
      subtitle: `${this.counts().nodes} nodes · ${this.counts().tasks} tasks · ${formatDate(this.ctx.today())}`,
      columns: [
        { header: 'Code', width: 0.8 },
        { header: 'Type', width: 1.1 },
        { header: 'Title', width: 4 },
        { header: 'Progress', width: 0.9, align: 'right' },
        { header: 'Estimate', width: 0.9, align: 'right' },
        { header: 'Start', width: 1 },
        { header: 'Finish', width: 1 },
        { header: 'Missing', width: 1.4 },
      ],
      rows: this.exportRows(),
      landscape: true,
    });
    await this.platform.files.save(`${slug(p?.name)}-wbs.pdf`, 'application/pdf', bytes);
    this.toast.success('WBS PDF exported.');
  }
  protected async print() {
    const p = this.ctx.project();
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
    const rows = this.flatAll()
      .map(
        ({ node: n }) =>
          `<tr><td>${esc(n.code)}</td><td>${KIND_LABEL[n.kind]}</td><td style="padding-left:${8 + n.depth * 14}px">${esc(n.title)}</td><td>${n.progress}%</td><td>${n.estimateMinutes ? esc(formatMinutes(n.estimateMinutes)) : ''}</td><td>${n.start ?? ''}</td><td>${n.finish ?? ''}</td><td>${esc(n.missing.join(', '))}</td></tr>`,
      )
      .join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(p?.name ?? 'WBS')}</title><style>body{font-family:system-ui,sans-serif;color:#211725}table{border-collapse:collapse;width:100%;font-size:12px}td,th{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left}</style></head><body><h1>${esc(p?.name ?? '')} — WBS</h1><table><thead><tr><th>Code</th><th>Type</th><th>Title</th><th>Progress</th><th>Estimate</th><th>Start</th><th>Finish</th><th>Missing</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    await this.platform.files.print(html, `${p?.name ?? 'Project'} WBS`);
  }
}

function newNode(projectId: string, kind: WbsKind, title: string, parentId: string | null, order: number): Omit<WbsNode, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'> {
  return { projectId, kind, title, parentId, order, milestone: false, milestoneDate: null, approved: false, locked: true, origin: 'manual' };
}
