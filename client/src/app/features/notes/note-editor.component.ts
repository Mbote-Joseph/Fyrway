import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Note, SketchData, StickyColor, Task } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PLATFORM } from '../../core/platform/platform';
import { noteMarkdown, notePdf, type NoteDocInput } from '../../core/domain/export';
import { formatDateTime } from '../../shared/util/format';
import { KIND_LABELS, NotesService, STICKY_COLORS, noteTitle } from './notes.service';
import { SketchCanvasComponent } from './sketch-canvas.component';
import { RichTextEditorComponent, type RichTextChange } from '../../shared/ui/rich-text-editor.component';
import { plainToRichHtml, richToBlocks, richToMarkdown } from '../../core/domain/rich-text';
import { previewDataUrl } from './sketch-render';
import { formatBytes, parseTags } from './stroke-utils';

const DEBOUNCE_MS = 600;

interface Draft {
  title: string;
  body: string;
  bodyHtml: string | null;
  tags: string;
  transcription: string;
}

/** Editor for one note of any kind, with debounced autosave and a "Saved" indicator. */
@Component({
  selector: 'fy-note-editor',
  imports: [FormsModule, RouterLink, IconComponent, SketchCanvasComponent, RichTextEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  @if (note(); as n) {
    <section class="stack editor" [attr.aria-label]="kindLabel(n) + ': ' + title(n)">
      @if (n.deletedAt) {
        <div class="banner danger" role="alert"><fy-icon name="trash" /> This note is in Trash.
          <button class="btn sm" type="button" (click)="restore(n)">Restore</button></div>
      }
      @if (n.conflictOf) {
        <div class="banner" role="status"><fy-icon name="warning" />
          <span>Conflict copy — compare with original. Both versions were kept when two devices edited this note.
            <a [routerLink]="['/notes', n.conflictOf]">Open the original</a></span></div>
      }
      @for (c of conflictCopies(); track c.id) {
        <div class="banner" role="status"><fy-icon name="warning" />
          <span>A conflict copy of this note exists — compare with original. <a [routerLink]="['/notes', c.id]">Open the conflict copy</a></span></div>
      }
      <div class="row between">
        <span class="eyebrow">{{ kindLabel(n) }}</span>
        <div class="row">
          <span class="small save-state" [class.pending]="state() !== 'saved'" role="status" aria-live="polite">{{ stateLabel() }}</span>
          <button type="button" class="btn sm" [attr.aria-pressed]="n.pinned" (click)="togglePin(n)">
            <fy-icon name="pin" /> {{ n.pinned ? 'Unpin' : 'Pin' }}</button>
          @if (n.kind !== 'sketch') {
            <button type="button" class="btn sm" (click)="exportMarkdown(n)" [attr.aria-label]="'Export ' + title(n) + ' as Markdown'"><fy-icon name="download" /> Markdown</button>
            <button type="button" class="btn sm" (click)="exportPdf(n)" [attr.aria-label]="'Export ' + title(n) + ' as PDF'"><fy-icon name="download" /> PDF</button>
          }
          <button type="button" class="btn sm danger" (click)="remove(n)"><fy-icon name="trash" /> Delete</button>
          @if (closable()) { <button type="button" class="btn sm" (click)="closed.emit()">Close</button> }
        </div>
      </div>

      @if (n.kind !== 'sticky') {
        <div class="field">
          <label [for]="uid + '-title'">Title</label>
          <input [id]="uid + '-title'" class="input" [ngModel]="draft().title" (ngModelChange)="edit({ title: $event })" name="title" autocomplete="off" />
        </div>
      }

      @switch (n.kind) {
        @case ('text') {
          <div class="field">
            <span class="label" [id]="uid + '-body-label'">Note</span>
            <fy-rich-text [html]="richHtml()" label="Note" [labelId]="uid + '-body-label'" (changed)="richChanged($event)"
                          [placeholder]="'Write your note. Format with the toolbar or ' + mod + 'B, ' + mod + 'I, ' + mod + 'U.'" />
          </div>
        }
        @case ('sticky') {
          <div class="field">
            <label [for]="uid + '-body'">Sticky note text</label>
            <textarea [id]="uid + '-body'" class="textarea sticky" rows="5" [style.background]="'var(--fyr-sticky-' + n.color + ')'"
                      [ngModel]="draft().body" (ngModelChange)="edit({ body: $event })" name="body"></textarea>
          </div>
          <div class="field">
            <label [for]="uid + '-color'">Color</label>
            <select [id]="uid + '-color'" class="select" [ngModel]="n.color" (ngModelChange)="setColor(n, $event)" name="color">
              @for (c of colors; track c.value) { <option [value]="c.value">{{ c.label }}</option> }
            </select>
          </div>
        }
        @case ('sketch') {
          <fy-sketch-canvas [noteId]="n.id" [sketch]="n.sketch" [title]="title(n)" (changed)="sketchChanged($event)" />
          <div class="field">
            <label [for]="uid + '-tr'">Transcription (optional)</label>
            <textarea [id]="uid + '-tr'" class="textarea" rows="2" [ngModel]="draft().transcription" (ngModelChange)="edit({ transcription: $event })"
                      name="tr" placeholder="Type what the handwriting says to make it searchable."></textarea>
          </div>
        }
      }

      <div class="grid-2">
        <div class="field">
          <label [for]="uid + '-tags'">Tags</label>
          <input [id]="uid + '-tags'" class="input" [ngModel]="draft().tags" (ngModelChange)="edit({ tags: $event })" name="tags" placeholder="research, meeting" />
          <span class="hint">Separate tags with commas.</span>
        </div>
        <div class="field">
          <label [for]="uid + '-proj'">Project</label>
          <select [id]="uid + '-proj'" class="select" [ngModel]="n.projectId ?? ''" (ngModelChange)="setProject(n, $event)" name="proj" [disabled]="!!n.taskId">
            <option value="">No project (standalone)</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select>
          @if (n.taskId) { <span class="hint">Belongs to task “{{ taskTitle(n.taskId) }}”.</span> }
        </div>
      </div>

      <div class="field">
        <span class="label" [id]="uid + '-links'">Linked tasks</span>
        <ul class="row chips" [attr.aria-labelledby]="uid + '-links'">
          @for (t of linkedTasks(); track t.id) {
            <li class="tag"><a [routerLink]="['/tasks', t.id]">{{ t.title }}</a>
              <button type="button" class="x" [attr.aria-label]="'Unlink ' + t.title" (click)="unlink(n, t.id)">×</button></li>
          } @empty { <li class="muted small">No linked tasks.</li> }
        </ul>
        @if (linkable().length) {
          <label class="sr-only" [for]="uid + '-link'">Link a task</label>
          <select [id]="uid + '-link'" class="select" [ngModel]="''" (ngModelChange)="link(n, $event)" name="link">
            <option value="">Link a task…</option>
            @for (t of linkable(); track t.id) { <option [value]="t.id">{{ t.title }}</option> }
          </select>
        }
      </div>

      <div class="field">
        <span class="label">Attachments</span>
        <ul class="list">
          @for (a of attachments(); track a.id) {
            <li class="row" style="padding: 6px 0">
              <fy-icon name="attach" /><span class="grow truncate">{{ a.filename }}</span>
              <span class="muted small mono">{{ bytes(a.size) }}</span>
              <button type="button" class="btn sm" (click)="notes.download(a)" [attr.aria-label]="'Download ' + a.filename">Download</button>
              <button type="button" class="btn sm ghost" (click)="notes.removeAttachment(n, a)" [attr.aria-label]="'Remove ' + a.filename">Remove</button>
            </li>
          }
        </ul>
        <div><button type="button" class="btn sm" (click)="notes.attach(n)"><fy-icon name="attach" /> Attach file</button>
          <span class="muted small"> Up to 25 MB.</span></div>
      </div>
      <p class="muted small">Edited <span class="mono">{{ when(n.updatedAt) }}</span> · revision <span class="mono">{{ n.rev }}</span></p>
    </section>
  } @else {
    <p class="muted">This note no longer exists.</p>
  }`,
  styles: [`
    .sticky { color: var(--fyr-sticky-text); border: 0; }
    .save-state { color: var(--fyr-complete); }
    .save-state.pending { color: var(--fyr-text-muted); }
    .chips { list-style: none; padding: 0; margin: 0; }
    .tag a { color: inherit; }
    .x { background: none; border: 0; cursor: pointer; color: inherit; padding: 0 0 0 6px; font-size: 1rem; min-width: 24px; }
  `],
})
export class NoteEditorComponent {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly notes = inject(NotesService);
  readonly noteId = input.required<string>();
  readonly closable = input(false);
  readonly closed = output<void>();
  readonly deleted = output<Note>();

  protected readonly uid = 'ne-' + Math.random().toString(36).slice(2, 8);
  protected readonly colors = STICKY_COLORS;
  protected readonly note = computed(() => this.store.get('note', this.noteId()));
  protected readonly draft = signal<Draft>({ title: '', body: '', bodyHtml: null, tags: '', transcription: '' });
  private readonly rich = viewChild(RichTextEditorComponent);
  protected readonly mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl+';
  /** HTML for the editor: the stored formatted body, else the older plain text converted once. */
  protected readonly richHtml = computed(() => {
    const n = this.note();
    if (!n || n.kind !== 'text') return '';
    return n.bodyHtml ?? (n.body ? plainToRichHtml(n.body) : '');
  });
  protected readonly state = signal<'saved' | 'pending' | 'saving'>('saved');
  protected readonly stateLabel = computed(() => ({ saved: 'Saved', pending: 'Unsaved changes', saving: 'Saving…' })[this.state()]);

  private dirty: Partial<Draft> = {};
  private pendingSketch: SketchData | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly conflictCopies = computed(() => this.store.list('note')().filter((x) => x.conflictOf === this.noteId()));
  protected readonly attachments = computed(() => {
    this.store.list('attachment')();
    return this.notes.attachmentsOf(this.noteId());
  });
  protected readonly linkedTasks = computed(() => {
    const n = this.note();
    if (!n) return [];
    return n.linkedTaskIds.map((id) => this.store.get('task', id)).filter((t) => !!t && !t.deletedAt) as Task[];
  });
  protected readonly linkable = computed(() => {
    const n = this.note();
    if (!n) return [];
    const linked = new Set(n.linkedTaskIds);
    return this.store
      .list('task')()
      .filter((t) => !linked.has(t.id) && (!n.projectId || t.projectId === n.projectId) && t.status !== 'cancelled')
      .sort((a, b) => a.title.localeCompare(b.title))
      .slice(0, 200);
  });

  constructor() {
    effect(() => {
      this.noteId();
      const n = untracked(() => this.note());
      this.flush();
      this.draft.set({ title: n?.title ?? '', body: n?.body ?? '', bodyHtml: n?.bodyHtml ?? null, tags: (n?.tags ?? []).join(', '), transcription: n?.transcription ?? '' });
      this.state.set('saved');
    });
    // Save pending edits when the page is hidden or unloaded (reload, app switch, tab close).
    const onHide = () => this.flush();
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
      this.flush();
    });
  }

  protected edit(patch: Partial<Draft>) {
    this.draft.update((d) => ({ ...d, ...patch }));
    this.dirty = { ...this.dirty, ...patch };
    this.schedule();
  }

  protected richChanged(e: RichTextChange) {
    this.edit({ body: e.text, bodyHtml: e.html });
  }

  protected sketchChanged(s: SketchData) {
    this.pendingSketch = s;
    this.schedule();
  }

  private schedule() {
    this.state.set('pending');
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), DEBOUNCE_MS);
  }

  /** Write pending edits now (debounce elapsed, note switched, or component destroyed). */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const n = untracked(() => this.note());
    const d = this.dirty;
    const sketch = this.pendingSketch;
    this.dirty = {};
    this.pendingSketch = null;
    if (!n || n.deletedAt || (!Object.keys(d).length && !sketch)) return;
    const patch: Partial<Note> = {};
    if (d.title !== undefined) patch.title = d.title;
    if (d.body !== undefined) patch.body = d.body;
    if (d.bodyHtml !== undefined) patch.bodyHtml = d.bodyHtml || null;
    if (d.tags !== undefined) patch.tags = parseTags(d.tags);
    if (d.transcription !== undefined) patch.transcription = d.transcription.trim() || null;
    if (sketch) {
      patch.sketch = sketch;
      try {
        patch.previewDataUrl = previewDataUrl(sketch);
      } catch {
        /* preview is optional */
      }
    }
    this.state.set('saving');
    this.notes.save(n.id, patch);
    void this.store.flush().then(() => {
      if (!this.timer) this.state.set('saved');
    });
  }

  private saveNow(n: Note, patch: Partial<Note>) {
    this.flush();
    this.state.set('saving');
    this.notes.save(n.id, patch);
    void this.store.flush().then(() => {
      if (!this.timer) this.state.set('saved');
    });
  }

  protected togglePin(n: Note) {
    this.saveNow(n, { pinned: !n.pinned });
  }

  protected setColor(n: Note, c: StickyColor) {
    this.saveNow(n, { color: c });
  }

  protected setProject(n: Note, id: string) {
    this.saveNow(n, { projectId: id || null });
  }

  protected link(n: Note, id: string) {
    if (id) this.saveNow(n, { linkedTaskIds: [...n.linkedTaskIds, id] });
  }

  protected unlink(n: Note, id: string) {
    this.saveNow(n, { linkedTaskIds: n.linkedTaskIds.filter((x) => x !== id) });
  }

  protected remove(n: Note) {
    this.flush();
    this.notes.remove(n);
    this.deleted.emit(n);
  }

  private docInput(n: Note): NoteDocInput {
    this.flush();
    const d = this.draft();
    const cur = this.store.get('note', n.id) ?? n;
    const project = cur.projectId ? this.store.get('project', cur.projectId)?.name : null;
    const title = cur.kind === 'sticky' ? noteTitle({ ...cur, body: d.body }) : d.title.trim() || noteTitle(cur);
    const json = cur.kind === 'text' ? this.rich()?.json() : null;
    return {
      title,
      body: d.body,
      kind: cur.kind === 'sticky' ? 'sticky' : 'text',
      tags: parseTags(d.tags),
      context: project ?? null,
      updatedAt: cur.updatedAt,
      richMarkdown: json ? richToMarkdown(json) : null,
      richBlocks: json ? richToBlocks(json) : null,
    };
  }
  private fileBase(title: string) {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';
  }
  protected async exportMarkdown(n: Note) {
    const doc = this.docInput(n);
    await this.platform.files.save(`${this.fileBase(doc.title)}.md`, 'text/markdown', noteMarkdown(doc));
    this.toast.success('Note exported as Markdown.');
  }
  protected async exportPdf(n: Note) {
    const doc = this.docInput(n);
    await this.platform.files.save(`${this.fileBase(doc.title)}.pdf`, 'application/pdf', notePdf(doc));
    this.toast.success('Note exported as PDF.');
  }

  protected restore(n: Note) {
    this.store.restore('note', n.id);
  }

  protected taskTitle(id: string) {
    return this.store.get('task', id)?.title ?? 'Task';
  }

  protected title(n: Note) {
    return noteTitle(n);
  }

  protected kindLabel(n: Note) {
    return KIND_LABELS[n.kind];
  }

  protected when(iso: string) {
    return formatDateTime(iso);
  }

  protected bytes(n: number) {
    return formatBytes(n);
  }
}
