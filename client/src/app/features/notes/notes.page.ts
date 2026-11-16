import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Note, NoteKind } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { relativeTime } from '../../shared/util/format';
import { KIND_LABELS, NotesService, STICKY_COLORS, noteTitle, sortNotes } from './notes.service';
import { strokeCountLabel } from './stroke-utils';

/** All notes across projects: filter by kind, tag and project; pinned first; text search. */
@Component({
  selector: 'fy-notes-page',
  imports: [FormsModule, RouterLink, IconComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <div class="page-header">
      <div><p class="eyebrow">Notebook</p><h1>Notes</h1></div>
      <div class="row">
        <label class="sr-only" for="np-new-project">Project for new notes</label>
        <select id="np-new-project" class="select" [(ngModel)]="newProject" name="np">
          <option value="">Standalone (no project)</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select>
        <button type="button" class="btn" (click)="add('text')"><fy-icon name="notes" /> New note</button>
        <button type="button" class="btn" (click)="add('sticky')"><fy-icon name="sticky" /> New sticky note</button>
        <button type="button" class="btn primary" (click)="add('sketch')"><fy-icon name="sketch" /> New sketch</button>
      </div>
    </div>

    <div class="card filters row" role="search" aria-label="Filter notes">
      <div class="field grow">
        <label for="nf-q">Search notes</label>
        <input id="nf-q" type="search" class="input" [ngModel]="q()" (ngModelChange)="q.set($event)" name="q" placeholder="Title, text, tags or transcription" />
      </div>
      <div class="field">
        <label for="nf-kind">Kind</label>
        <select id="nf-kind" class="select" [ngModel]="kind()" (ngModelChange)="kind.set($event)" name="kind">
          <option value="">All kinds</option><option value="text">Notes</option><option value="sticky">Sticky notes</option><option value="sketch">Sketches</option>
        </select>
      </div>
      <div class="field">
        <label for="nf-tag">Tag</label>
        <select id="nf-tag" class="select" [ngModel]="tag()" (ngModelChange)="tag.set($event)" name="tag">
          <option value="">All tags</option>
          @for (t of tags(); track t) { <option [value]="t">{{ t }}</option> }
        </select>
      </div>
      <div class="field">
        <label for="nf-proj">Project</label>
        <select id="nf-proj" class="select" [ngModel]="project()" (ngModelChange)="project.set($event)" name="proj">
          <option value="">All projects</option><option value="__none__">Standalone</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select>
      </div>
    </div>

    <p class="muted small" aria-live="polite">{{ filtered().length }} of {{ allNotes().length }} notes</p>

    @if (filtered().length === 0) {
      <fy-empty icon="notes" [title]="allNotes().length ? 'No notes match these filters' : 'No notes yet'"
                [message]="allNotes().length ? 'Clear a filter or search for something else.' : 'Create a note, a sticky note or a sketch. Notes on projects and tasks show up here too.'" />
    } @else {
      <ul class="notes-grid" aria-label="Notes">
        @for (n of filtered(); track n.id) {
          <li>
            <a class="card note-card" [routerLink]="['/notes', n.id]" [class.sticky]="n.kind === 'sticky'"
               [style.background]="n.kind === 'sticky' ? 'var(--fyr-sticky-' + n.color + ')' : null">
              @if (n.kind === 'sketch' && n.previewDataUrl) { <img [src]="n.previewDataUrl" alt="" class="thumb" /> }
              <span class="row small">
                <span class="eyebrow">{{ kindLabel(n) }}</span>
                @if (n.kind === 'sticky') { <span class="small">· {{ colorLabel(n) }}</span> }
                @if (n.pinned) { <span class="chip no-dot planned">Pinned</span> }
                @if (n.conflictOf) { <span class="chip warning">Conflict copy</span> }
              </span>
              <strong class="ttl">{{ title(n) }}</strong>
              @if (n.kind !== 'sketch' && n.body && n.title) { <span class="ex small">{{ n.body.slice(0, 160) }}</span> }
              <span class="small meta">
                @if (n.kind === 'sketch') { {{ strokes(n) }} · }
                {{ where(n) }} · {{ ago(n.updatedAt) }}
              </span>
              @if (n.tags.length) { <span class="row">@for (t of n.tags; track t) { <span class="tag">{{ t }}</span> }</span> }
            </a>
          </li>
        }
      </ul>
    }
  </div>`,
  styles: [`
    .filters { align-items: flex-end; margin-bottom: 12px; }
    .grow { flex: 1; min-width: 200px; }
    .notes-grid { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
    .note-card { display: flex; flex-direction: column; gap: 6px; color: inherit; text-decoration: none; height: 100%; }
    .note-card:hover { border-color: var(--fyr-brand-accent); }
    .note-card.sticky { color: var(--fyr-sticky-text); }
    .note-card.sticky .eyebrow, .note-card.sticky .meta { color: var(--fyr-sticky-text); opacity: 0.8; }
    .meta { color: var(--fyr-text-muted); }
    .ex { white-space: pre-line; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
    .thumb { width: 100%; aspect-ratio: 3 / 2; object-fit: contain; background: #fff; border-radius: 8px; border: 1px solid var(--fyr-border); }
  `],
})
export class NotesPage {
  private readonly store = inject(StoreService);
  private readonly notes = inject(NotesService);
  private readonly router = inject(Router);

  protected readonly q = signal('');
  protected readonly kind = signal<'' | NoteKind>('');
  protected readonly tag = signal('');
  protected readonly project = signal('');
  protected newProject = '';

  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)),
  );
  private readonly projectNames = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p.name])));
  protected readonly allNotes = computed(() => this.store.list('note')());
  protected readonly tags = computed(() => [...new Set(this.allNotes().flatMap((n) => n.tags))].sort());
  protected readonly filtered = computed(() => {
    const q = this.q().trim().toLowerCase();
    const k = this.kind();
    const tag = this.tag();
    const p = this.project();
    return this.allNotes()
      .filter((n) => {
        if (k && n.kind !== k) return false;
        if (tag && !n.tags.includes(tag)) return false;
        if (p === '__none__' && n.projectId) return false;
        if (p && p !== '__none__' && n.projectId !== p) return false;
        if (q) {
          // Sketches are searchable by title, tags and transcription only.
          const hay = [n.title, n.kind === 'sketch' ? '' : n.body, n.tags.join(' '), n.transcription ?? ''].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort(sortNotes);
  });

  protected add(kind: NoteKind) {
    const n = this.notes.create(kind, { projectId: this.newProject || null }, this.allNotes().filter((x) => (x.projectId ?? '') === this.newProject && !x.taskId));
    void this.router.navigate(['/notes', n.id]);
  }

  protected title(n: Note) {
    return noteTitle(n);
  }
  protected kindLabel(n: Note) {
    return KIND_LABELS[n.kind];
  }
  protected colorLabel(n: Note) {
    return STICKY_COLORS.find((c) => c.value === n.color)?.label ?? n.color;
  }
  protected strokes(n: Note) {
    return strokeCountLabel(n.sketch?.strokes.length ?? 0);
  }
  protected where(n: Note) {
    if (n.taskId) return `Task: ${this.store.get('task', n.taskId)?.title ?? '—'}`;
    if (n.projectId) return this.projectNames().get(n.projectId) ?? 'Project';
    return 'Standalone';
  }
  protected ago(iso: string) {
    return relativeTime(iso);
  }
}
