import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import type { Note, StickyColor } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { NotesService, STICKY_COLORS, noteTitle } from './notes.service';

type Layout = { x: number; y: number; w: number; h: number };
const MIN_W = 140;
const MIN_H = 110;
const MAX_W = 520;
const MAX_H = 480;
const STEP = 16;

function clampLayout(l: Layout): Layout {
  return {
    x: Math.max(0, Math.round(l.x)),
    y: Math.max(0, Math.round(l.y)),
    w: Math.min(MAX_W, Math.max(MIN_W, Math.round(l.w))),
    h: Math.min(MAX_H, Math.max(MIN_H, Math.round(l.h))),
  };
}

/** One sticky note card with its own debounced text autosave. */
@Component({
  selector: 'fy-sticky-card',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <textarea class="text" [attr.aria-label]="'Sticky note text (' + colorLabel() + ')'" [ngModel]="text()" (ngModelChange)="edit($event)"
              name="t" placeholder="Write a sticky note"></textarea>
    <div class="foot">
      <span class="clr small">{{ colorLabel() }}</span>
      <span class="small saved" aria-live="polite">{{ pending() ? 'Saving…' : 'Saved' }}</span>
    </div>`,
  styles: [`
    :host { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .text { flex: 1; resize: none; border: 0; background: transparent; color: var(--fyr-sticky-text); font: inherit; padding: 4px 8px; min-height: 0; }
    .text:focus { outline: 2px solid var(--fyr-focus); outline-offset: -2px; }
    .foot { display: flex; justify-content: space-between; padding: 0 8px 4px; color: var(--fyr-sticky-text); opacity: 0.75; }
  `],
})
export class StickyCardComponent {
  private readonly notes = inject(NotesService);
  readonly note = input.required<Note>();
  protected readonly text = signal('');
  protected readonly pending = signal(false);
  protected readonly colorLabel = computed(() => STICKY_COLORS.find((c) => c.value === this.note().color)?.label ?? this.note().color);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty: string | null = null;

  constructor() {
    effect(() => {
      const id = this.note().id;
      untracked(() => {
        if (this.dirty === null) this.text.set(this.note().body);
        void id;
      });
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

  protected edit(v: string) {
    this.text.set(v);
    this.dirty = v;
    this.pending.set(true);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 600);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.dirty !== null) {
      this.notes.save(this.note().id, { body: this.dirty });
      this.dirty = null;
    }
    this.pending.set(false);
  }
}

/**
 * Sticky note board. Layout (x/y/w/h) is stored on each note. Move by dragging the
 * handle, with arrow keys on the handle (Shift+arrows resize), or with the Arrange buttons.
 */
@Component({
  selector: 'fy-sticky-board',
  imports: [FormsModule, IconComponent, StickyCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="board" role="list" aria-label="Sticky notes board" [style.height.px]="boardHeight()">
    <div class="canvas" [style.width.px]="boardWidth()">
      @for (n of notes(); track n.id) {
        @let l = layoutOf(n);
        <article class="sticky" role="listitem" [attr.aria-label]="'Sticky note: ' + title(n)"
                 [style.left.px]="l.x" [style.top.px]="l.y" [style.width.px]="l.w" [style.height.px]="l.h"
                 [style.background]="'var(--fyr-sticky-' + n.color + ')'">
          <header class="bar">
            <button type="button" class="handle" [attr.aria-label]="'Move sticky note ' + title(n)"
                    title="Drag to move. Arrow keys move, Shift + arrow keys resize."
                    (pointerdown)="startDrag($event, n, 'move')" (keydown)="key($event, n)">
              <fy-icon name="menu" [size]="16" />
            </button>
            <label class="sr-only" [for]="'sc-' + n.id">Color</label>
            <select class="clr" [id]="'sc-' + n.id" [ngModel]="n.color" (ngModelChange)="setColor(n, $event)" [name]="'c' + n.id">
              @for (c of colors; track c.value) { <option [value]="c.value">{{ c.label }}</option> }
            </select>
            <details class="arrange">
              <summary [attr.aria-label]="'Arrange ' + title(n)"><fy-icon name="more" [size]="16" /></summary>
              <div class="menu" role="group" [attr.aria-label]="'Arrange ' + title(n)">
                <button type="button" class="btn sm" (click)="nudge(n, 0, -STEP)">Move up</button>
                <button type="button" class="btn sm" (click)="nudge(n, 0, STEP)">Move down</button>
                <button type="button" class="btn sm" (click)="nudge(n, -STEP, 0)">Move left</button>
                <button type="button" class="btn sm" (click)="nudge(n, STEP, 0)">Move right</button>
                <button type="button" class="btn sm" (click)="grow(n, 32, 24)">Larger</button>
                <button type="button" class="btn sm" (click)="grow(n, -32, -24)">Smaller</button>
                <button type="button" class="btn sm" (click)="pin(n)">{{ n.pinned ? 'Unpin' : 'Pin' }}</button>
                <button type="button" class="btn sm danger" (click)="remove(n)">Delete</button>
              </div>
            </details>
            <button type="button" class="del" (click)="remove(n)" [attr.aria-label]="'Delete sticky note ' + title(n)"><fy-icon name="trash" [size]="16" /></button>
          </header>
          <fy-sticky-card [note]="n" />
          <span class="resize" aria-hidden="true" (pointerdown)="startDrag($event, n, 'resize')"></span>
        </article>
      }
    </div>
  </div>`,
  styles: [`
    .board { position: relative; overflow: auto; border: 1px dashed var(--fyr-border); border-radius: 12px; background: var(--fyr-surface); min-height: 220px; }
    .canvas { position: relative; min-height: 100%; min-width: 100%; height: 100%; }
    .sticky { position: absolute; display: flex; flex-direction: column; border-radius: 8px; box-shadow: var(--fyr-shadow); color: var(--fyr-sticky-text); }
    .bar { display: flex; align-items: center; gap: 4px; padding: 4px; }
    .handle, .del, summary { display: inline-flex; align-items: center; justify-content: center; min-width: 32px; min-height: 32px; border: 0;
      background: transparent; color: inherit; border-radius: 6px; cursor: grab; touch-action: none; }
    .del, summary { cursor: pointer; }
    summary { list-style: none; } summary::-webkit-details-marker { display: none; }
    .handle:focus-visible, .del:focus-visible, summary:focus-visible { outline: 2px solid var(--fyr-focus); }
    .clr { flex: 1; min-width: 0; border: 0; background: transparent; color: inherit; font-size: 0.75rem; }
    .arrange { position: relative; }
    .menu { position: absolute; right: 0; top: 34px; z-index: 5; display: grid; gap: 4px; padding: 8px; background: var(--fyr-surface);
      border: 1px solid var(--fyr-border); border-radius: 8px; box-shadow: var(--fyr-shadow); width: 140px; color: var(--fyr-text); }
    .resize { position: absolute; right: 0; bottom: 0; width: 18px; height: 18px; cursor: nwse-resize; touch-action: none;
      background: linear-gradient(135deg, transparent 50%, rgba(33,23,37,.35) 50%); border-bottom-right-radius: 8px; }
    @media (pointer: coarse) { .handle, .del, summary { min-width: 44px; min-height: 44px; } .resize { width: 28px; height: 28px; } }
  `],
})
export class StickyBoardComponent {
  private readonly store = inject(StoreService);
  private readonly service = inject(NotesService);
  readonly notes = input.required<Note[]>();
  protected readonly colors = STICKY_COLORS;
  protected readonly STEP = STEP;
  /** Live layout while dragging (committed on release). */
  private readonly live = signal<Record<string, Layout>>({});
  private drag: { id: string; kind: 'move' | 'resize'; sx: number; sy: number; start: Layout } | null = null;

  protected readonly boardHeight = computed(() => {
    let h = 220;
    for (const n of this.notes()) {
      const l = this.layoutOf(n);
      h = Math.max(h, l.y + l.h + 24);
    }
    return Math.min(h, 900);
  });
  protected readonly boardWidth = computed(() => {
    let w = 0;
    for (const n of this.notes()) {
      const l = this.layoutOf(n);
      w = Math.max(w, l.x + l.w + 16);
    }
    return w;
  });

  layoutOf(n: Note): Layout {
    return this.live()[n.id] ?? n.layout ?? { x: 16, y: 16, w: 200, h: 160 };
  }

  /** Latest stored note: rapid key presses can arrive before the template re-renders with the new layout. */
  private fresh(n: Note): Note {
    return this.store.get('note', n.id) ?? n;
  }

  protected title(n: Note) {
    return noteTitle(n);
  }

  private commit(n: Note, l: Layout) {
    const c = clampLayout(l);
    const cur = this.fresh(n).layout;
    if (cur && cur.x === c.x && cur.y === c.y && cur.w === c.w && cur.h === c.h) return;
    this.service.save(n.id, { layout: c });
  }

  protected nudge(n: Note, dx: number, dy: number) {
    const l = this.layoutOf(this.fresh(n));
    this.commit(n, { ...l, x: l.x + dx, y: l.y + dy });
  }

  protected grow(n: Note, dw: number, dh: number) {
    const l = this.layoutOf(this.fresh(n));
    this.commit(n, { ...l, w: l.w + dw, h: l.h + dh });
  }

  protected key(e: KeyboardEvent, n: Note) {
    const d: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    if (e.shiftKey) this.grow(n, v[0] * STEP, v[1] * STEP);
    else this.nudge(n, v[0] * STEP, v[1] * STEP);
  }

  protected startDrag(e: PointerEvent, n: Note, kind: 'move' | 'resize') {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    this.drag = { id: n.id, kind, sx: e.clientX, sy: e.clientY, start: this.layoutOf(n) };
    const move = (ev: PointerEvent) => {
      const g = this.drag;
      if (!g) return;
      const dx = ev.clientX - g.sx;
      const dy = ev.clientY - g.sy;
      const l = g.kind === 'move' ? { ...g.start, x: g.start.x + dx, y: g.start.y + dy } : { ...g.start, w: g.start.w + dx, h: g.start.h + dy };
      this.live.update((m) => ({ ...m, [g.id]: clampLayout(l) }));
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      const g = this.drag;
      this.drag = null;
      if (!g) return;
      const l = this.live()[g.id];
      const note = this.store.get('note', g.id);
      if (l && note) this.commit(note, l);
      this.live.update((m) => {
        const { [g.id]: _, ...rest } = m;
        return rest;
      });
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  protected setColor(n: Note, c: StickyColor) {
    this.service.save(n.id, { color: c });
  }

  protected pin(n: Note) {
    this.service.save(n.id, { pinned: !n.pinned });
  }

  protected remove(n: Note) {
    this.service.remove(n);
  }
}
