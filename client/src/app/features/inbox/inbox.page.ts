import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PROJECT_TYPE_LABELS, SELF_PROJECT_TYPES, defaultTaskClientId, projectDefaults, taskDefaults } from '../../core/data/defaults';
import { ClientSelectComponent } from '../../shared/ui/client-select.component';
import type { InboxItem, Priority, ProjectType, WorkType } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, formatDateTime, relativeTime } from '../../shared/util/format';
import { NotesService } from '../notes/notes.service';

const KIND_LABEL: Record<InboxItem['kind'], string> = { task: 'Task', idea: 'Idea', note: 'Note' };

/** Inbox: capture fast, triage into a project task or a note, or archive. */
@Component({
  selector: 'fy-inbox',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent, ClientSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './inbox.page.html',
  styleUrl: './inbox.page.scss',
})
export class InboxPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly notes = inject(NotesService);
  private readonly router = inject(Router);
  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');

  protected readonly kindLabel = KIND_LABEL;
  protected readonly priorities: Priority[] = ['urgent', 'high', 'medium', 'low'];
  protected readonly priorityLabels = PRIORITY_LABELS;
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly types = Object.keys(PROJECT_TYPE_LABELS) as ProjectType[];

  protected readonly tab = signal<'open' | 'history'>('open');
  protected readonly kindFilter = signal<'' | InboxItem['kind']>('');
  protected readonly wtFilter = signal<'' | WorkType>('');
  protected readonly selected = signal<ReadonlySet<string>>(new Set());

  private readonly items = this.store.list('inbox_item');
  protected readonly open = computed(() =>
    this.items()
      .filter((i) => i.state === 'open')
      .sort((a, b) => Number(b.workType === 'unplanned') - Number(a.workType === 'unplanned') || a.capturedAt.localeCompare(b.capturedAt)),
  );
  protected readonly visible = computed(() =>
    this.open().filter((i) => (!this.kindFilter() || i.kind === this.kindFilter()) && (!this.wtFilter() || i.workType === this.wtFilter())),
  );
  protected readonly unplannedCount = computed(() => this.open().filter((i) => i.workType === 'unplanned').length);
  protected readonly history = computed(() => this.items().filter((i) => i.state !== 'open').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => p.status !== 'archived' && p.status !== 'completed' && !p.archivedAt).sort((a, b) => a.name.localeCompare(b.name)),
  );

  // capture
  protected text = '';
  protected kind: InboxItem['kind'] = 'task';
  protected workType: WorkType = 'unplanned';

  // triage dialog state
  protected readonly triaging = signal<InboxItem | null>(null);
  protected tInto: 'task' | 'note' = 'task';
  protected tProject = '';
  protected tNewName = '';
  protected tNewType: ProjectType = 'side';
  protected readonly tClient = signal('');
  protected tTitle = '';
  protected tPriority: Priority = 'medium';
  protected tStart = '';
  protected tDue = '';
  protected tWorkType: WorkType = 'planned';
  protected readonly tError = signal('');

  protected capture() {
    const text = this.text.trim();
    if (!text) return;
    this.store.create('inbox_item', { text, kind: this.kind, workType: this.workType, capturedAt: new Date().toISOString(), state: 'open' });
    this.text = '';
    this.toast.success('Captured to Inbox.');
  }

  protected age(i: InboxItem) {
    return relativeTime(i.capturedAt);
  }
  protected when(iso: string) {
    return formatDateTime(iso);
  }
  protected isSel(id: string) {
    return this.selected().has(id);
  }
  protected toggleSel(id: string) {
    const s = new Set(this.selected());
    if (s.has(id)) s.delete(id);
    else s.add(id);
    this.selected.set(s);
  }
  protected toggleAll(on: boolean) {
    this.selected.set(on ? new Set(this.visible().map((i) => i.id)) : new Set());
  }
  protected readonly allSelected = computed(() => this.visible().length > 0 && this.visible().every((i) => this.selected().has(i.id)));

  protected archive(items: InboxItem[]) {
    if (!items.length) return;
    this.store.transaction(() => {
      for (const i of items) this.store.update('inbox_item', i.id, { state: 'archived' });
    });
    this.selected.set(new Set());
    this.toast.success(items.length === 1 ? 'Archived.' : `Archived ${items.length} items.`, {
      label: 'Undo',
      run: () => this.store.transaction(() => items.forEach((i) => this.store.update('inbox_item', i.id, { state: 'open' }))),
    });
  }
  protected archiveSelected() {
    this.archive(this.open().filter((i) => this.selected().has(i.id)));
  }
  protected reopen(i: InboxItem) {
    this.store.update('inbox_item', i.id, { state: 'open', triagedToId: null, triagedToType: null });
    this.toast.success('Back in the Inbox.');
  }
  protected remove(i: InboxItem) {
    this.store.remove('inbox_item', i.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('inbox_item', i.id) });
  }

  protected startTriage(i: InboxItem) {
    this.triaging.set(i);
    this.tInto = i.kind === 'note' || i.kind === 'idea' ? (i.kind === 'note' ? 'note' : 'task') : 'task';
    this.tProject = this.projects()[0]?.id ?? '__new__';
    this.resetTriageClient();
    this.tNewName = '';
    this.tTitle = i.text;
    this.tPriority = i.workType === 'unplanned' ? 'high' : 'medium';
    this.tStart = '';
    this.tDue = '';
    this.tWorkType = i.workType;
    this.tError.set('');
    setTimeout(() => this.dlg()?.nativeElement.showModal());
  }
  protected closeTriage() {
    this.dlg()?.nativeElement.close();
    this.triaging.set(null);
  }

  protected setTriageProject(id: string) {
    this.tProject = id;
    this.resetTriageClient();
  }

  /** Default client: the project's default client, else "Me" for own-work projects, else none. */
  protected resetTriageClient() {
    const ws = this.store.activeWorkspaceId();
    if (this.tProject === '__new__') this.tClient.set(SELF_PROJECT_TYPES.includes(this.tNewType) ? this.store.selfClientId() : '');
    else this.tClient.set(defaultTaskClientId(this.store.get('project', this.tProject), ws) ?? '');
  }

  protected triage() {
    const item = this.triaging();
    if (!item) return;
    const title = this.tTitle.trim();
    if (!title) return this.tError.set('Give it a title.');
    if (this.tInto === 'task' && (!this.tProject || this.tProject === '__standalone__')) return this.tError.set('Choose a project.');
    if (this.tProject === '__new__' && !this.tNewName.trim()) return this.tError.set('Name the new project.');
    if (this.tInto === 'task' && !this.tClient()) return this.tError.set('Choose a client for this task.');
    if (this.tStart && this.tDue && this.tStart > this.tDue) return this.tError.set('The start date is after the due date.');

    let targetId = '';
    this.store.transaction(() => {
      let projectId: string | null = this.tProject && this.tProject !== '__standalone__' ? this.tProject : null;
      if (projectId === '__new__') {
        const chosen = this.store.get('client', this.tClient());
        const p = this.store.create('project', {
          ...projectDefaults(this.tNewType),
          name: this.tNewName.trim(),
          clientId: this.tInto === 'task' && chosen && chosen.kind !== 'self' ? chosen.id : null,
        });
        projectId = p.id;
      }
      if (this.tInto === 'task') {
        const t = this.store.create('task', {
          ...taskDefaults(projectId as string, this.tClient()),
          title,
          description: title !== item.text ? item.text : '',
          priority: this.tPriority,
          startDate: this.tStart || null,
          dueDate: this.tDue || null,
          workType: this.tWorkType,
          status: 'ready',
          origin: 'inbox',
        });
        targetId = t.id;
      } else {
        const n = this.notes.create('text', { projectId });
        this.notes.save(n.id, { title, body: title !== item.text ? item.text : '' });
        targetId = n.id;
      }
      this.store.update('inbox_item', item.id, { state: 'triaged', triagedToType: this.tInto, triagedToId: targetId });
    });
    const into = this.tInto;
    this.closeTriage();
    this.toast.success(into === 'task' ? 'Task created from Inbox.' : 'Note created from Inbox.', {
      label: 'Open',
      run: () => void this.router.navigate([into === 'task' ? '/tasks' : '/notes', targetId]),
    });
  }

  protected targetLink(i: InboxItem): string[] | null {
    if (!i.triagedToId || !i.triagedToType) return null;
    return [i.triagedToType === 'task' ? '/tasks' : '/notes', i.triagedToId];
  }
  protected targetTitle(i: InboxItem): string {
    if (i.triagedToType === 'task') return this.store.get('task', i.triagedToId)?.title ?? 'Deleted task';
    if (i.triagedToType === 'note') return this.store.get('note', i.triagedToId)?.title || 'Note';
    return '';
  }
}
