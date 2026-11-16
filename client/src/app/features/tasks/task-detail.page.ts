import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { defaultSettings, taskDefaults } from '../../core/data/defaults';
import { newId, nowIso } from '../../core/data/ids';
import { PLATFORM } from '../../core/platform/platform';
import { DEPENDENCY_LABELS, dependencyLabel, validateDependency } from '../../core/domain/schedule';
import type { Attachment, ChecklistItem, CustomField, Dependency, DependencyType, Priority, RecurrenceRule, Task, TaskStatus } from '../../core/model/types';
import { ActivityFeedComponent } from '../../shared/ui/activity-feed.component';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { StatusChipComponent } from '../../shared/ui/status-chip.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, STATUS_LABELS, formatDateTime, formatDue, formatMinutes, localToday } from '../../shared/util/format';
import { NotebookComponent } from '../notes/notebook.component';
import { ReminderEditorComponent } from '../reminders/reminder-editor.component';
import { ChecklistEditorComponent } from './checklist-editor.component';
import { RecurrenceEditorComponent } from './recurrence-editor.component';
import { TaskActionsService } from './task-actions.service';
import { MAX_ATTACHMENT_BYTES, ageDays, customFieldKey, detectMissedHandoff, isAging, safeFilename } from './task-util';
import { CommentBoxComponent } from './comment-box.component';
import { TimeLogComponent } from './time-log.component';
import { ClientSelectComponent } from '../../shared/ui/client-select.component';

/** /tasks/:id — full task details next to the work (Flow + Feedback). */
@Component({
  selector: 'fy-task-detail',
  imports: [
    ClientSelectComponent,
    FormsModule, RouterLink, IconComponent, StatusChipComponent, ActivityFeedComponent, ChecklistEditorComponent,
    RecurrenceEditorComponent, TimeLogComponent, NotebookComponent, ReminderEditorComponent, CommentBoxComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-detail.page.html',
  styleUrl: './task-detail.page.scss',
})
export class TaskDetailPage {
  private readonly store = inject(StoreService);
  private readonly actions = inject(TaskActionsService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly platform = inject(PLATFORM);

  readonly id = input.required<string>();

  protected readonly statuses: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done', 'cancelled'];
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly priorities: Priority[] = ['urgent', 'high', 'medium', 'low'];
  protected readonly priorityLabels = PRIORITY_LABELS;
  protected readonly depTypes = Object.entries(DEPENDENCY_LABELS) as [DependencyType, string][];
  protected readonly today = localToday();

  protected readonly task = computed(() => {
    const t = this.store.get('task', this.id());
    return t && !t.deletedAt ? t : undefined;
  });
  protected readonly trashed = computed(() => !!this.store.get('task', this.id())?.deletedAt);
  protected readonly project = computed(() => this.store.get('project', this.task()?.projectId));
  protected readonly client = computed(() => this.store.get('client', this.task()?.clientId));
  protected readonly parent = computed(() => this.store.get('task', this.task()?.parentTaskId));
  private readonly settings = computed(() => this.store.workspace()?.settings ?? defaultSettings());
  private readonly allTasks = this.store.list('task');
  protected readonly projectTasks = computed(() => {
    const pid = this.task()?.projectId;
    return this.allTasks().filter((t) => t.projectId === pid);
  });
  protected readonly subtasks = computed(() => this.projectTasks().filter((t) => t.parentTaskId === this.id()).sort((a, b) => a.order - b.order));

  // dependencies
  private readonly deps = computed(() => this.store.list('dependency')().filter((d) => d.projectId === this.task()?.projectId));
  protected readonly predecessors = computed(() =>
    this.deps().filter((d) => d.successorId === this.id()).map((d) => ({ dep: d, task: this.store.get('task', d.predecessorId) })),
  );
  protected readonly successors = computed(() =>
    this.deps().filter((d) => d.predecessorId === this.id()).map((d) => ({ dep: d, task: this.store.get('task', d.successorId) })),
  );
  protected readonly blocksOpen = computed(
    () => this.successors().filter((s) => s.task && !s.task.deletedAt && s.task.status !== 'done' && s.task.status !== 'cancelled').length,
  );
  protected readonly depCandidates = computed(() =>
    this.projectTasks().filter((t) => t.id !== this.id()).sort((a, b) => a.title.localeCompare(b.title)),
  );
  protected depOther = '';
  protected depDir: 'pred' | 'succ' = 'pred';
  protected depType: DependencyType = 'FS';
  protected depLag = 0;
  protected readonly depError = signal('');

  // requirements
  protected readonly requirements = computed(() =>
    this.store.list('requirement')().filter((r) => r.projectId === this.task()?.projectId).sort((a, b) => a.ref.localeCompare(b.ref)),
  );
  protected readonly links = computed(() =>
    this.store
      .list('trace_link')()
      .filter((l) => l.targetType === 'task' && l.targetId === this.id())
      .map((l) => ({ link: l, req: this.store.get('requirement', l.requirementId) })),
  );
  protected readonly unlinkedRequirements = computed(() => {
    const linked = new Set(this.links().map((l) => l.link.requirementId));
    return this.requirements().filter((r) => !linked.has(r.id));
  });
  protected reqPick = '';

  // time
  protected readonly actualMinutes = computed(() =>
    this.store.list('time_entry')().filter((e) => e.taskId === this.id() && e.endedAt).reduce((s, e) => s + (e.minutes || 0), 0),
  );

  protected readonly timeEntries = computed(() => this.store.list('time_entry')().filter((e) => e.taskId === this.id()).length);
  protected readonly noteCount = computed(() => this.store.list('note')().filter((n) => n.taskId === this.id()).length);
  protected readonly commentCount = computed(
    () => this.store.list('event')().filter((e) => e.entityId === this.id() && e.type === 'comment').length,
  );

  /**
   * Optional sections stay collapsed until they have something in them (then they open,
   * so nothing filled in is ever hidden) or you open them yourself.
   */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  /** Sections that had content stay open (removing the last item doesn't fold it away mid-edit). */
  private readonly latched = new Set<string>();
  protected isOpen(key: string, hasContent: boolean): boolean {
    const k = `${this.id()}:${key}`;
    if (hasContent) this.latched.add(k);
    return this.latched.has(k) || this.opened().has(k);
  }
  protected toggled(key: string, ev: Event) {
    const open = (ev.target as HTMLDetailsElement).open;
    key = `${this.id()}:${key}`;
    if (!open) this.latched.delete(key);
    if (open === this.opened().has(key)) return;
    this.opened.update((s) => {
      const n = new Set(s);
      if (open) n.add(key);
      else n.delete(key);
      return n;
    });
  }
  /** "More details" in the side card: open when any optional field differs from its default. */
  protected readonly moreDetailsFilled = computed(() => {
    const t = this.task();
    if (!t) return false;
    return (
      t.workType === 'unplanned' || !!t.assignee || !!t.startDate || !!t.dueTime || !!t.durationDays ||
      t.commitment === 'committed' || !!t.estimateMinutes || t.tags.length > 0
    );
  });

  // attachments
  protected readonly attachments = computed(() =>
    this.store.list('attachment')().filter((a) => a.ownerType === 'task' && a.ownerId === this.id()),
  );

  // flow signals
  protected readonly aging = computed(() => {
    const t = this.task();
    return t ? isAging(t, this.today, this.settings().agingThresholdDays) : false;
  });
  protected readonly age = computed(() => (this.task() ? ageDays(this.task() as Task, this.today) : 0));
  private readonly handoff = computed(() => {
    const t = this.task();
    if (!t) return null;
    const s = this.settings();
    return detectMissedHandoff(t, {
      events: this.store.list('event')(),
      predecessors: this.predecessors().map((p) => p.task),
      today: this.today,
      calendar: { workingDays: s.workingDays, holidays: s.holidays },
    });
  });
  protected readonly missedHandoff = computed<string | null>(() => this.handoff()?.message ?? null);

  // editing helpers
  protected tagsText = '';
  protected feedbackFrom = '';
  protected reviewNotes = '';
  protected subtaskTitle = '';

  constructor() {
    effect(() => {
      const t = this.task();
      untracked(() => {
        this.tagsText = t?.tags.join(', ') ?? '';
        this.reviewNotes = t?.reviewNotes ?? '';
        this.feedbackFrom = t?.feedbackFrom ?? '';
      });
    });
    // Log a missed handoff once per task (and once per kind of miss).
    effect(() => {
      const h = this.handoff();
      const t = this.task();
      if (!h || !t) return;
      untracked(() => this.actions.recordMissedHandoff(t, h));
    });
  }

  // ------------------------------------------------------------ updates
  protected save(patch: Partial<Task>) {
    const t = this.task();
    if (t) this.store.update('task', t.id, patch);
  }
  /** Every task keeps a client; an invoiced task keeps its client until its invoice line is removed. */
  protected setClient(id: string) {
    const t = this.task();
    if (!t || id === t.clientId) return;
    if (!id) {
      this.toast.error('A task must belong to a client. Choose "Me (personal)" for your own work.');
      return;
    }
    if (t.invoiceLineId) {
      this.toast.error('This task is on an invoice. Remove it from the invoice before changing its client.');
      return;
    }
    this.save({ clientId: id });
    this.toast.success(`Task is now for ${this.store.get('client', id)?.name ?? 'the client'}.`);
  }
  protected saveTitle(v: string) {
    const title = v.trim();
    if (title && title !== this.task()?.title) this.save({ title });
  }
  protected saveText(key: 'description' | 'nextAction' | 'assignee' | 'blockedBy' | 'blockedReason', v: string) {
    const val = key === 'description' ? v : v.trim() || null;
    if ((this.task()?.[key] ?? null) !== val) this.save({ [key]: val } as Partial<Task>);
  }
  protected saveDate(key: 'startDate' | 'dueDate', v: string) {
    this.save({ [key]: v || null } as Partial<Task>);
  }
  protected saveNumber(key: 'durationDays', v: string) {
    const n = v === '' ? null : Math.max(0, Math.round(Number(v)));
    this.save({ [key]: Number.isFinite(n as number) || n === null ? n : null } as Partial<Task>);
  }
  protected saveEstimate(h: string, m: string) {
    const total = Math.round((Number(h) || 0) * 60 + (Number(m) || 0));
    this.save({ estimateMinutes: total > 0 ? total : null });
  }
  protected estH(t: Task) {
    return t.estimateMinutes ? Math.floor(t.estimateMinutes / 60) : '';
  }
  protected estM(t: Task) {
    return t.estimateMinutes ? t.estimateMinutes % 60 : '';
  }
  protected saveTags() {
    const tags = [...new Set(this.tagsText.split(',').map((s) => s.trim()).filter(Boolean))];
    this.save({ tags });
  }
  protected setStatus(v: string) {
    const t = this.task();
    if (t) void this.actions.setStatus(t, v as TaskStatus);
  }
  protected markDone() {
    const t = this.task();
    if (t) void this.actions.markDone(t);
  }
  protected start() {
    const t = this.task();
    if (t) void this.actions.start(t);
  }
  protected setBlocked(on: boolean) {
    const t = this.task();
    if (!t) return;
    if (on) this.save({ blocked: true, blockedReason: t.blockedReason || 'Blocked' });
    else this.save({ blocked: false });
  }
  protected setChecklist(key: 'checklist' | 'acceptance', items: ChecklistItem[]) {
    this.save({ [key]: items } as Partial<Task>);
  }
  protected setRecurrence(r: RecurrenceRule | null) {
    this.save({ recurrence: r });
  }

  // feedback
  protected requestFeedback() {
    const from = this.feedbackFrom.trim();
    if (!from) {
      this.toast.error('Name who you need feedback from.');
      return;
    }
    const t = this.task();
    if (!t) return;
    const patch: Partial<Task> = { feedbackRequestedAt: nowIso(), feedbackResolvedAt: null, feedbackFrom: from };
    if (t.status === 'in_progress' || t.status === 'ready' || t.status === 'backlog') {
      void this.actions.setStatus(t, 'in_review', patch);
    } else this.save(patch);
    this.toast.success(`Feedback requested from ${from}.`);
  }
  protected resolveFeedback() {
    this.save({ feedbackResolvedAt: nowIso(), reviewNotes: this.reviewNotes.trim() || null });
    this.toast.success('Feedback resolved.');
  }
  protected requestAgain() {
    this.save({ feedbackRequestedAt: null, feedbackResolvedAt: null });
  }

  // subtasks
  protected addSubtask() {
    const t = this.task();
    const title = this.subtaskTitle.trim();
    if (!t || !title) return;
    this.store.create('task', { ...taskDefaults(t.projectId, t.clientId ?? null), title, parentTaskId: t.id, status: 'ready', wbsNodeId: t.wbsNodeId ?? null });
    this.subtaskTitle = '';
  }
  protected toggleSubtask(s: Task) {
    if (s.status === 'done') void this.actions.setStatus(s, 'ready');
    else void this.actions.markDone(s);
  }

  // requirements
  protected linkRequirement() {
    const t = this.task();
    if (!t || !this.reqPick) return;
    this.store.create('trace_link', { projectId: t.projectId, requirementId: this.reqPick, targetType: 'task', targetId: t.id, evidence: null, verified: false });
    this.reqPick = '';
  }
  protected unlink(id: string) {
    this.store.remove('trace_link', id);
    this.toast.success('Requirement unlinked.', { label: 'Undo', run: () => this.store.restore('trace_link', id) });
  }

  // dependencies
  protected addDependency() {
    const t = this.task();
    this.depError.set('');
    if (!t || !this.depOther) return;
    const lag = Math.trunc(Number(this.depLag) || 0);
    const dep = this.depDir === 'pred'
      ? { predecessorId: this.depOther, successorId: t.id, type: this.depType, lagDays: lag }
      : { predecessorId: t.id, successorId: this.depOther, type: this.depType, lagDays: lag };
    const v = validateDependency(dep, this.projectTasks(), this.deps());
    if (!v.ok) {
      this.depError.set(v.error);
      return;
    }
    this.store.create('dependency', { ...dep, projectId: t.projectId });
    this.depOther = '';
    this.depLag = 0;
    this.toast.success('Dependency added.');
  }
  /** Edit type/lag of an existing dependency (validated; the dependency itself is not a duplicate). */
  protected editDependency(d: Dependency, patch: { type?: DependencyType; lagDays?: number }, ev?: Event) {
    this.depError.set('');
    const next = { ...d, ...patch, lagDays: patch.lagDays !== undefined ? Number(patch.lagDays) : d.lagDays };
    if (next.type === d.type && next.lagDays === d.lagDays) return;
    const v = validateDependency({ ...next, id: d.id }, this.projectTasks(), this.deps());
    if (!v.ok) {
      this.depError.set(v.error);
      if (ev) (ev.target as HTMLInputElement | HTMLSelectElement).value = String(patch.type ? d.type : d.lagDays);
      return;
    }
    this.store.update('dependency', d.id, { type: next.type, lagDays: next.lagDays });
    this.toast.success(`Dependency updated to ${dependencyLabel(next)}.`);
  }
  protected removeDependency(id: string) {
    this.store.remove('dependency', id);
    this.toast.success('Dependency removed.', { label: 'Undo', run: () => this.store.restore('dependency', id) });
  }
  protected depLabel(d: { type: DependencyType; lagDays: number }) {
    return dependencyLabel(d);
  }

  // custom fields
  protected field = { label: '', value: '' };
  protected addField() {
    const t = this.task();
    const label = this.field.label.trim();
    if (!t || !label) return;
    const key = customFieldKey(label, t.customFields ?? []);
    if (!key) {
      this.toast.error(`A field called “${label}” already exists.`);
      return;
    }
    this.save({ customFields: [...(t.customFields ?? []), { key, label, value: this.field.value.trim() }] });
    this.field = { label: '', value: '' };
  }
  protected editField(f: CustomField, patch: Partial<CustomField>) {
    const t = this.task();
    if (t) this.save({ customFields: (t.customFields ?? []).map((x) => (x.key === f.key ? { ...x, ...patch } : x)) });
  }
  protected removeField(f: CustomField) {
    const t = this.task();
    if (!t) return;
    const prev = t.customFields ?? [];
    this.save({ customFields: prev.filter((x) => x.key !== f.key) });
    this.toast.success(`Removed “${f.label}”.`, { label: 'Undo', run: () => this.save({ customFields: prev }) });
  }
  protected fields(t: Task): CustomField[] {
    return t.customFields ?? [];
  }
  protected val(e: Event) {
    return (e.target as HTMLInputElement).value;
  }

  // attachments
  protected async attach() {
    const t = this.task();
    if (!t) return;
    const f = await this.platform.files.pick([]);
    if (!f) return;
    if (f.data.byteLength > MAX_ATTACHMENT_BYTES) {
      this.toast.error(`“${f.name}” is larger than 25 MB.`);
      return;
    }
    const filename = safeFilename(f.name);
    const key = newId();
    let sha = '';
    try {
      const buf = await crypto.subtle.digest('SHA-256', f.data.slice().buffer as ArrayBuffer);
      sha = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      /* digest unavailable */
    }
    await this.store.persist([
      { sql: 'INSERT OR REPLACE INTO blobs (key, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)', params: [key, f.mime, f.data.byteLength, f.data, nowIso()] },
    ]);
    this.store.create('attachment', {
      ownerType: 'task', ownerId: t.id, filename, mime: f.mime, size: f.data.byteLength, sha256: sha, localKey: key, remoteKey: null, uploadState: 'local',
    });
    this.toast.success(`Attached ${filename}.`);
  }
  protected async download(a: Attachment) {
    const rows = a.localKey
      ? await this.store.sql<{ data: Uint8Array | ArrayBuffer; mime: string }>('SELECT data, mime FROM blobs WHERE key = ?', [a.localKey])
      : [];
    const row = rows[0];
    if (!row) {
      this.toast.error('This file is not on this device yet.');
      return;
    }
    const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
    await this.platform.files.save(safeFilename(a.filename), row.mime || a.mime, bytes);
  }
  protected removeAttachment(a: Attachment) {
    this.store.remove('attachment', a.id);
    this.toast.success(`Removed ${a.filename}.`, { label: 'Undo', run: () => this.store.restore('attachment', a.id) });
  }
  protected size(n: number) {
    return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  }

  protected async remove() {
    const t = this.task();
    if (!t) return;
    const ok = await this.confirm.confirm('Move task to Trash?', `“${t.title}” and its subtasks move to Trash. You can undo or restore later.`, {
      danger: true, confirmLabel: 'Move to Trash',
    });
    if (!ok) return;
    const pid = t.projectId;
    this.actions.remove(t);
    void this.router.navigate(['/projects', pid]);
  }
  protected restore() {
    this.store.restore('task', this.id());
  }

  protected fmtDue(t: Task) {
    return formatDue(t.dueDate, t.dueTime, this.today);
  }
  protected fmtDT(iso?: string | null) {
    return formatDateTime(iso);
  }
  protected fmtMin(m?: number | null) {
    return formatMinutes(m);
  }
  protected taskTitle(t?: Task) {
    return t?.title ?? 'Deleted task';
  }
}
