import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { nowIso } from '../../core/data/ids';
import { PROJECT_TYPE_LABELS, defaultSettings } from '../../core/data/defaults';
import type { Project, ProjectStatus, ProjectType } from '../../core/model/types';
import { todayISO } from '../../core/domain/dates';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { formatDate } from '../../shared/util/format';
import { HEALTH_UI, PROJECT_STATUSES, PROJECT_STATUS_LABELS, groupBy, healthFor } from './project-ui';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

type GroupKey = 'type' | 'status' | 'client' | 'none';
type SortKey = 'name' | 'end' | 'progress' | 'updated' | 'health';
const HEALTH_RANK = { off_track: 0, at_risk: 1, on_track: 2, not_started: 3, done: 4 } as const;

@Component({
  selector: 'fy-projects-list',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent, ComboboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './projects-list.page.html',
  styles: [
    `.filters { gap: 8px; margin-bottom: 16px; } .filters .field { min-width: 140px; }
     .group { margin-bottom: 24px; } .group h2 { font-size: 1rem; margin-bottom: 8px; }
     .proj { display: grid; grid-template-columns: 1fr minmax(120px, 200px) auto; gap: 12px; align-items: center; padding: 12px 16px; }
     .proj .name { font-weight: 700; color: var(--fyr-text); text-decoration: none; } .proj .name:hover { text-decoration: underline; }
     .swatch { width: 10px; height: 10px; border-radius: 3px; display: inline-block; margin-right: 6px; }
     .prog { display: flex; align-items: center; gap: 8px; } .prog .progress { flex: 1; }
     .acts { display: flex; gap: 4px; }
     @media (max-width: 700px) { .proj { grid-template-columns: 1fr; } }`,
  ],
})
export class ProjectsListPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly types = Object.keys(PROJECT_TYPE_LABELS) as ProjectType[];
  protected readonly statusLabels = PROJECT_STATUS_LABELS;
  protected readonly statuses = PROJECT_STATUSES;
  protected readonly healthUi = HEALTH_UI;
  protected readonly formatDate = formatDate;

  protected readonly q = signal('');
  protected readonly fType = signal<ProjectType | ''>('');
  protected readonly fStatus = signal<ProjectStatus | ''>('');
  protected readonly fClient = signal('');
  protected readonly fTag = signal('');
  protected readonly group = signal<GroupKey>('type');
  protected readonly sort = signal<SortKey>('name');
  protected readonly showArchived = signal(false);

  private readonly settings = computed(() => this.store.workspace()?.settings ?? defaultSettings());
  protected readonly today = computed(() => todayISO(this.settings().timezone));
  /** Projects holding tasks of the filtered client (a project can hold tasks of many clients). */
  private readonly clientProjects = computed(() => {
    const c = this.fClient();
    return new Set(c ? this.store.list('task')().filter((t) => t.clientId === c).map((t) => t.projectId) : []);
  });
  protected readonly clients = computed(() => this.store.list('client')().slice().sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients(), { currentId: this.fClient() }));
  private readonly clientName = computed(() => new Map(this.store.list('client')().map((c) => [c.id, c.name])));
  protected readonly allProjects = computed(() => this.store.list('project')());
  protected readonly tags = computed(() => [...new Set(this.allProjects().flatMap((p) => p.tags))].sort());

  /** Per-project health + next due, computed once per store change. */
  private readonly meta = computed(() => {
    const byProject = groupBy(this.store.list('task')(), (t) => t.projectId);
    const deps = groupBy(this.store.list('dependency')(), (d) => d.projectId);
    const risks = groupBy(this.store.list('risk')(), (r) => r.projectId);
    const issues = groupBy(this.store.list('issue')(), (r) => r.projectId);
    const today = this.today();
    const m = new Map<string, { health: ReturnType<typeof healthFor>; nextDue: string | null; open: number }>();
    for (const p of this.allProjects()) {
      const tasks = byProject.get(p.id) ?? [];
      const open = tasks.filter((t) => !t.archivedAt && t.status !== 'done' && t.status !== 'cancelled');
      const nextDue = open.map((t) => t.dueDate).filter((d): d is string => !!d).sort()[0] ?? null;
      m.set(p.id, {
        health: healthFor(p, tasks, deps.get(p.id) ?? [], risks.get(p.id) ?? [], issues.get(p.id) ?? [], this.settings(), today),
        nextDue,
        open: open.length,
      });
    }
    return m;
  });
  protected metaOf(id: string) {
    return this.meta().get(id);
  }

  protected readonly filtered = computed(() => {
    const q = this.q().trim().toLowerCase();
    const names = this.clientName();
    const meta = this.meta();
    const list = this.allProjects().filter(
      (p) =>
        (this.showArchived() ? true : p.status !== 'archived') &&
        (!this.fType() || p.type === this.fType()) &&
        (!this.fStatus() || p.status === this.fStatus()) &&
        (!this.fClient() || p.clientId === this.fClient() || this.clientProjects().has(p.id)) &&
        (!this.fTag() || p.tags.includes(this.fTag())) &&
        (!q || `${p.name} ${p.objective} ${names.get(p.clientId ?? '') ?? ''} ${p.tags.join(' ')}`.toLowerCase().includes(q)),
    );
    const s = this.sort();
    const cmp: Record<SortKey, (a: Project, b: Project) => number> = {
      name: (a, b) => a.name.localeCompare(b.name),
      end: (a, b) => (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999'),
      progress: (a, b) => (meta.get(b.id)?.health.progress ?? 0) - (meta.get(a.id)?.health.progress ?? 0),
      updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      health: (a, b) => HEALTH_RANK[meta.get(a.id)?.health.level ?? 'done'] - HEALTH_RANK[meta.get(b.id)?.health.level ?? 'done'],
    };
    return list.sort((a, b) => cmp[s](a, b) || a.name.localeCompare(b.name));
  });

  protected readonly groups = computed(() => {
    const g = this.group();
    const names = this.clientName();
    if (g === 'none') return [{ key: 'all', label: 'All projects', items: this.filtered() }];
    const key = (p: Project) => (g === 'type' ? p.type : g === 'status' ? p.status : p.clientId ?? '');
    const label = (k: string) =>
      g === 'type' ? PROJECT_TYPE_LABELS[k as ProjectType] : g === 'status' ? PROJECT_STATUS_LABELS[k as ProjectStatus] : names.get(k) ?? 'No client';
    const order = g === 'type' ? this.types : g === 'status' ? this.statuses : null;
    const m = groupBy(this.filtered(), key);
    const keys = order ? (order as string[]).filter((k) => m.has(k)) : [...m.keys()].sort((a, b) => label(a).localeCompare(label(b)));
    return keys.map((k) => ({ key: k, label: label(k), items: m.get(k) ?? [] }));
  });

  protected clientOf(p: Project) {
    return p.clientId ? this.clientName().get(p.clientId) : undefined;
  }

  protected clearFilters() {
    this.q.set('');
    this.fType.set('');
    this.fStatus.set('');
    this.fClient.set('');
    this.fTag.set('');
  }

  protected archive(p: Project) {
    this.store.update('project', p.id, { status: 'archived', archivedAt: nowIso(), statusBeforeArchive: p.status });
    this.store.logEvent('project', p.id, 'archived', { message: p.name });
    this.toast.success(`${p.name} archived. Linked invoices stay in Invoices.`, { label: 'Undo', run: () => this.restore(p.id) });
  }
  protected restore(id: string) {
    const p = this.store.get('project', id);
    if (!p) return;
    this.store.update('project', id, { status: p.statusBeforeArchive ?? 'active', archivedAt: null, statusBeforeArchive: null });
    this.store.logEvent('project', id, 'restored', { message: p.name });
    this.toast.success(`${p.name} restored.`);
  }
  protected async trash(p: Project) {
    const ok = await this.confirm.confirm(
      `Move ${p.name} to Trash?`,
      'Its tasks and notes stay with it and come back if you restore it. Invoices are never deleted.',
      { danger: true, confirmLabel: 'Move to Trash' },
    );
    if (!ok) return;
    this.store.remove('project', p.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('project', p.id) });
  }
}
