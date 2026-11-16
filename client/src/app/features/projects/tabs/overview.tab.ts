import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../../core/data/store.service';
import { newId } from '../../../core/data/ids';
import type { Attachment, Contact, CustomField, Project } from '../../../core/model/types';
import { rankNextWork, detectConstraints } from '../../../core/domain/flow';
import { estimateVsActual } from '../../../core/domain/capacity';
import { buildWbsTree } from '../../../core/domain/wbs';
import { ToastService } from '../../../shared/ui/toast.service';
import { StatusChipComponent } from '../../../shared/ui/status-chip.component';
import { formatDate, formatMinutes } from '../../../shared/util/format';
import { ProjectContext } from '../project-context';
import { HEALTH_UI, healthFor } from '../project-ui';
import { IconComponent } from '../../../shared/ui/icon.component';
import { ReminderEditorComponent } from '../../reminders/reminder-editor.component';
import { AttachmentService } from '../../tasks/attachment.service';

/** Project overview: brief, deliverables, people, dates, health, flow signals and settings. */
@Component({
  selector: 'fy-project-overview',
  imports: [FormsModule, RouterLink, StatusChipComponent, IconComponent, ReminderEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './overview.tab.html',
  styles: [
    `.dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; } .dl dt { color: var(--fyr-text-muted); font-size: 0.8125rem; }
     .dl dd { margin: 0; } .pre { white-space: pre-wrap; margin: 0; } .reasons { margin: 0; padding-left: 18px; }
     .inline-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: flex-end; } .inline-form .field { flex: 1; min-width: 120px; }
     .wip .input { width: 96px; } .tags { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
     .add-row { display: flex; gap: 8px; } .add-row .input { flex: 1; min-width: 0; }
     .tagx { background: none; border: 0; cursor: pointer; color: inherit; padding: 0 0 0 4px; font: inherit; }`,
  ],
})
export class ProjectOverviewTab {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly files = inject(AttachmentService);
  protected readonly ctx = inject(ProjectContext);
  protected readonly formatDate = formatDate;
  protected readonly formatMinutes = formatMinutes;
  protected readonly healthUi = HEALTH_UI;

  protected readonly health = computed(() => {
    const p = this.ctx.project();
    if (!p) return null;
    return healthFor(
      p,
      this.ctx.tasks(),
      this.ctx.deps(),
      this.store.list('risk')().filter((r) => r.projectId === p.id),
      this.store.list('issue')().filter((r) => r.projectId === p.id),
      this.ctx.settings(),
      this.ctx.today(),
    );
  });

  /** Phases / deliverables from the WBS (top two levels). */
  protected readonly deliverables = computed(() => {
    const tree = buildWbsTree(this.ctx.id(), this.ctx.nodes(), this.ctx.tasks());
    return tree
      .filter((n) => !n.synthetic)
      .map((n) => ({ ...n, deliverables: n.children.filter((c) => c.kind === 'deliverable').map((c) => c.title).join(' · ') }));
  });

  protected readonly milestones = computed(() => {
    const today = this.ctx.today();
    const rows = [
      ...this.ctx.nodes().filter((n) => n.milestone && n.milestoneDate).map((n) => ({ id: n.id, title: n.title, date: n.milestoneDate as string, done: n.approved })),
      ...this.ctx.tasks().filter((t) => t.milestone && t.dueDate).map((t) => ({ id: t.id, title: t.title, date: t.dueDate as string, done: t.status === 'done' })),
    ];
    return rows.filter((r) => !r.done && r.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
  });

  /** Requirements edited after approval (need another review). */
  protected readonly changedReqs = computed(() => this.ctx.requirements().filter((r) => r.reviewStatus === 'changed').length);

  protected readonly attachments = computed(() =>
    this.store
      .list('attachment')()
      .filter((a) => a.ownerType === 'project' && a.ownerId === this.ctx.id())
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
  protected attach() {
    void this.files.pickAndAttach('project', this.ctx.id());
  }
  protected download(a: Attachment) {
    void this.files.download(a);
  }
  protected removeAttachment(a: Attachment) {
    this.files.remove(a);
  }

  protected readonly estimates = computed(() => {
    const entries = this.store.list('time_entry')().filter((e) => e.projectId === this.ctx.id());
    const eva = estimateVsActual(this.ctx.tasks(), entries);
    const logged = entries.reduce((s, e) => s + (e.minutes || 0), 0);
    const estimated = this.ctx.tasks().reduce((s, t) => s + (t.status !== 'cancelled' ? t.estimateMinutes ?? 0 : 0), 0);
    return { estimated, logged, variancePct: eva.totals.variancePct };
  });

  protected readonly depSummary = computed(() => {
    const deps = this.ctx.deps();
    const byId = this.ctx.taskById();
    const waiting = new Set(
      deps.filter((d) => {
        const pred = byId.get(d.predecessorId);
        const succ = byId.get(d.successorId);
        return pred && succ && pred.status !== 'done' && succ.status !== 'done' && d.type === 'FS';
      }).map((d) => d.successorId),
    ).size;
    const blocked = this.ctx.tasks().filter((t) => t.blocked && t.status !== 'done');
    return { links: deps.length, waiting, blocked };
  });

  protected readonly next = computed(() => {
    const p = this.ctx.project();
    if (!p) return [];
    const allTasks = this.store.list('task')();
    return rankNextWork({
      tasks: allTasks,
      deps: this.store.list('dependency')(),
      projects: this.store.list('project')(),
      today: this.ctx.today(),
      settings: this.ctx.settings(),
    })
      .filter((r) => r.task.projectId === p.id)
      .slice(0, 5);
  });

  protected readonly constraints = computed(() =>
    detectConstraints({ tasks: this.ctx.tasks(), settings: this.ctx.settings(), events: this.ctx.events(), deps: this.ctx.deps() }),
  );

  private patch(patch: Partial<Project>) {
    const p = this.ctx.project();
    if (p) this.store.update('project', p.id, patch);
  }

  // ------------------------------------------------------------------ WIP limit
  protected wipDraft: number | null = null;
  protected wipValue() {
    return this.wipDraft ?? this.ctx.project()?.wipLimit ?? 0;
  }
  protected saveWip() {
    const n = Math.max(0, Math.min(99, Math.round(Number(this.wipValue()) || 0)));
    this.patch({ wipLimit: n });
    this.wipDraft = null;
    this.toast.success(n ? `Project WIP limit set to ${n} in progress.` : 'Project WIP limit off. The workspace limit applies.');
  }
  protected readonly inProgress = computed(() => this.ctx.tasks().filter((t) => t.status === 'in_progress').length);

  // ------------------------------------------------------------------ contacts
  protected contact = { name: '', role: '', email: '' };
  protected addContact() {
    const p = this.ctx.project();
    const name = this.contact.name.trim();
    if (!p || !name) return;
    const c: Contact = { id: newId(), name, role: this.contact.role.trim() || undefined, email: this.contact.email.trim() || undefined };
    this.patch({ contacts: [...p.contacts, c] });
    this.contact = { name: '', role: '', email: '' };
    this.toast.success(`${name} added to stakeholders.`);
  }
  protected removeContact(id: string) {
    const p = this.ctx.project();
    if (!p) return;
    const prev = p.contacts;
    this.patch({ contacts: prev.filter((c) => c.id !== id) });
    this.toast.success('Contact removed.', { label: 'Undo', run: () => this.patch({ contacts: prev }) });
  }

  // ------------------------------------------------------------------ owners / tags
  protected newOwner = '';
  protected addOwner() {
    const p = this.ctx.project();
    const o = this.newOwner.trim();
    if (!p || !o || p.owners.includes(o)) return;
    this.patch({ owners: [...p.owners, o] });
    this.newOwner = '';
  }
  protected removeOwner(o: string) {
    const p = this.ctx.project();
    if (p) this.patch({ owners: p.owners.filter((x) => x !== o) });
  }
  protected newTag = '';
  protected addTag() {
    const p = this.ctx.project();
    const t = this.newTag.trim().replace(/^#/, '');
    if (!p || !t || p.tags.includes(t)) return;
    this.patch({ tags: [...p.tags, t] });
    this.newTag = '';
  }
  protected removeTag(t: string) {
    const p = this.ctx.project();
    if (p) this.patch({ tags: p.tags.filter((x) => x !== t) });
  }

  // ------------------------------------------------------------------ custom fields
  protected field = { label: '', value: '' };
  protected addField() {
    const p = this.ctx.project();
    const label = this.field.label.trim();
    if (!p || !label) return;
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `field_${p.customFields.length + 1}`;
    if (p.customFields.some((f) => f.key === key)) {
      this.toast.error(`A field called “${label}” already exists.`);
      return;
    }
    this.patch({ customFields: [...p.customFields, { key, label, value: this.field.value.trim() }] });
    this.field = { label: '', value: '' };
  }
  protected editField(f: CustomField, patch: Partial<CustomField>) {
    const p = this.ctx.project();
    if (p) this.patch({ customFields: p.customFields.map((x) => (x.key === f.key ? { ...x, ...patch } : x)) });
  }
  protected removeField(f: CustomField) {
    const p = this.ctx.project();
    if (!p) return;
    const prev = p.customFields;
    this.patch({ customFields: prev.filter((x) => x.key !== f.key) });
    this.toast.success(`Removed “${f.label}”.`, { label: 'Undo', run: () => this.patch({ customFields: prev }) });
  }
  protected val(e: Event) {
    return (e.target as HTMLInputElement).value;
  }
}
