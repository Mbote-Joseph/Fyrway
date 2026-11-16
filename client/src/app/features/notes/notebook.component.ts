import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Note, NoteKind } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { relativeTime } from '../../shared/util/format';
import { NoteEditorComponent } from './note-editor.component';
import { NotesService, noteTitle, sortNotes } from './notes.service';
import { StickyBoardComponent } from './sticky-board.component';
import { strokeCountLabel } from './stroke-utils';

/**
 * Notebook for a project or a task: typed notes, a sticky-note board and sketches.
 * Embedded on project and task pages (`<fy-notebook [projectId] [taskId]>`).
 */
@Component({
  selector: 'fy-notebook',
  imports: [RouterLink, IconComponent, EmptyStateComponent, NoteEditorComponent, StickyBoardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="stack notebook">
    <div class="row">
      <button type="button" class="btn sm" (click)="add('text')"><fy-icon name="notes" /> New note</button>
      <button type="button" class="btn sm" (click)="add('sticky')"><fy-icon name="sticky" /> New sticky note</button>
      <button type="button" class="btn sm" (click)="add('sketch')"><fy-icon name="sketch" /> New sketch</button>
      <span class="spacer"></span>
      @if (!taskId() && projectId() && taskNoteCount() > 0) {
        <label class="checkbox small"><input type="checkbox" [checked]="includeTasks()" (change)="includeTasks.set(!includeTasks())" />
          Include task notes ({{ taskNoteCount() }})</label>
      }
    </div>

    @if (all().length === 0) {
      <fy-empty icon="notes" title="No notes yet" message="Capture decisions, sticky notes or a quick sketch next to the work." />
    }

    @if (stickies().length) {
      <h3 class="h">Sticky notes <span class="muted small">({{ stickies().length }})</span></h3>
      <fy-sticky-board [notes]="stickies()" />
    }

    @if (pages().length) {
      <h3 class="h">Notes and sketches <span class="muted small">({{ pages().length }})</span></h3>
      <ul class="cards" aria-label="Notes and sketches">
        @for (n of pages(); track n.id) {
          <li class="card nb-card" [class.open]="openId() === n.id">
            <button type="button" class="open-btn" (click)="toggle(n.id)" [attr.aria-expanded]="openId() === n.id"
                    [attr.aria-label]="(openId() === n.id ? 'Close ' : 'Open ') + kindWord(n) + ' ' + title(n)">
              @if (n.kind === 'sketch') {
                @if (n.previewDataUrl) { <img [src]="n.previewDataUrl" alt="" class="thumb" /> }
                @else { <span class="thumb empty-thumb"><fy-icon name="sketch" [size]="28" /></span> }
              }
              <span class="t">
                @if (n.pinned) { <fy-icon name="pin" [size]="14" label="Pinned" /> }
                <strong>{{ title(n) }}</strong>
              </span>
              @if (n.kind === 'text' && n.body) { <span class="ex muted small">{{ excerpt(n) }}</span> }
              <span class="muted small meta">
                {{ n.kind === 'sketch' ? strokes(n) + ' · ' : '' }}{{ ago(n.updatedAt) }}
                @if (n.conflictOf) { · <span class="chip warning">Conflict copy</span> }
              </span>
              @if (n.tags.length) { <span class="row">@for (t of n.tags; track t) { <span class="tag">{{ t }}</span> }</span> }
            </button>
            <a class="small" [routerLink]="['/notes', n.id]">Open full page</a>
          </li>
        }
      </ul>
    }

    @if (openId(); as id) {
      <div class="card">
        <fy-note-editor [noteId]="id" [closable]="true" (closed)="openId.set(null)" (deleted)="openId.set(null)" />
      </div>
    }
  </div>`,
  styles: [`
    .h { margin: 8px 0 0; font-size: 1rem; }
    .cards { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
    .nb-card { padding: 12px; display: flex; flex-direction: column; gap: 6px; }
    .nb-card.open { outline: 2px solid var(--fyr-brand-accent); }
    .open-btn { all: unset; cursor: pointer; display: flex; flex-direction: column; gap: 6px; border-radius: 8px; }
    .open-btn:focus-visible { outline: 2px solid var(--fyr-focus); outline-offset: 2px; }
    .thumb { width: 100%; aspect-ratio: 3 / 2; object-fit: contain; background: #fff; border: 1px solid var(--fyr-border); border-radius: 8px; }
    .empty-thumb { display: flex; align-items: center; justify-content: center; color: var(--fyr-text-muted); }
    .t { display: flex; gap: 4px; align-items: center; }
    .ex { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-line; }
  `],
})
export class NotebookComponent {
  private readonly store = inject(StoreService);
  private readonly notes = inject(NotesService);
  readonly projectId = input<string | null>(null);
  readonly taskId = input<string | null>(null);

  protected readonly openId = signal<string | null>(null);
  protected readonly includeTasks = signal(false);

  private readonly scoped = computed(() => {
    const tid = this.taskId();
    const pid = this.projectId();
    const list = this.store.list('note')();
    if (tid) return list.filter((n) => n.taskId === tid || n.linkedTaskIds.includes(tid));
    if (pid) return list.filter((n) => n.projectId === pid);
    return list.filter((n) => !n.projectId && !n.taskId);
  });
  protected readonly taskNoteCount = computed(() => this.scoped().filter((n) => !!n.taskId).length);
  protected readonly all = computed(() => {
    const s = this.scoped();
    const out = this.taskId() || !this.projectId() || this.includeTasks() ? s : s.filter((n) => !n.taskId);
    return [...out].sort(sortNotes);
  });
  protected readonly stickies = computed(() => this.all().filter((n) => n.kind === 'sticky'));
  protected readonly pages = computed(() => this.all().filter((n) => n.kind !== 'sticky'));

  protected add(kind: NoteKind) {
    const n = this.notes.create(kind, { projectId: this.projectId(), taskId: this.taskId() }, this.all());
    if (kind !== 'sticky') this.openId.set(n.id);
  }

  protected toggle(id: string) {
    this.openId.set(this.openId() === id ? null : id);
  }

  protected title(n: Note) {
    return noteTitle(n);
  }

  protected kindWord(n: Note) {
    return n.kind === 'sketch' ? 'sketch' : 'note';
  }

  protected excerpt(n: Note) {
    return n.body.slice(0, 200);
  }

  protected strokes(n: Note) {
    return strokeCountLabel(n.sketch?.strokes.length ?? 0);
  }

  protected ago(iso: string) {
    return relativeTime(iso);
  }
}
