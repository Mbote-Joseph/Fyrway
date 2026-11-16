import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PLATFORM } from '../../core/platform/platform';
import { newId } from '../../core/data/ids';
import type { SketchData, Stroke, StrokePoint } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import {
  MAX_POINTS_PER_STROKE,
  MAX_STROKES,
  boundSketch,
  emptySketch,
  formatBytes,
  pointerPressure,
  quantizePoint,
  safeFilename,
  shouldAddPoint,
  sketchBytes,
  smoothPoint,
  strokeCountLabel,
  strokesHit,
} from './stroke-utils';
import { drawStroke, sketchPdf, sketchPng } from './sketch-render';

type Tool = 'pen' | 'highlighter' | 'eraser' | 'hand';

export const INK_COLORS = [
  { value: '#211725', label: 'Ink' },
  { value: '#9F342E', label: 'Brick' },
  { value: '#FF755F', label: 'Ember' },
  { value: '#FFC475', label: 'Glow' },
  { value: '#322337', label: 'Aubergine' },
  { value: '#3D507E', label: 'Blue' },
  { value: '#236450', label: 'Green' },
];

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
const PAPER = '#FFFFFF';

/**
 * Vector sketch canvas: Pointer Events (mouse, trackpad, touch, pen with pressure),
 * pen/highlighter/stroke eraser, undo/redo, zoom/pan (pinch, two-finger pan, hand tool,
 * buttons, ctrl/⌘-wheel, keyboard), smoothing, bounded payload, PNG/PDF export.
 */
@Component({
  selector: 'fy-sketch-canvas',
  imports: [FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="toolbar" role="toolbar" aria-label="Sketch tools">
    <div class="grp" role="group" aria-label="Tool">
      <button type="button" class="btn sm" [attr.aria-pressed]="tool() === 'pen'" (click)="tool.set('pen')" aria-label="Pen" title="Pen (P)"><fy-icon name="pen" /></button>
      <button type="button" class="btn sm" [attr.aria-pressed]="tool() === 'highlighter'" (click)="tool.set('highlighter')" aria-label="Highlighter" title="Highlighter (H)"><fy-icon name="highlighter" /></button>
      <button type="button" class="btn sm" [attr.aria-pressed]="tool() === 'eraser'" (click)="tool.set('eraser')" aria-label="Eraser" title="Eraser (E) — removes whole strokes"><fy-icon name="eraser" /></button>
      <button type="button" class="btn sm" [attr.aria-pressed]="tool() === 'hand'" (click)="tool.set('hand')" aria-label="Hand" title="Hand — pan (space + drag)"><fy-icon name="hand" /></button>
    </div>
    <div class="grp colors" role="radiogroup" aria-label="Color">
      @for (c of colors; track c.value) {
        <button type="button" class="swatch" role="radio" [attr.aria-checked]="color() === c.value" [attr.aria-label]="'Color ' + c.label"
                [title]="c.label" [style.background]="c.value" (click)="color.set(c.value)"></button>
      }
    </div>
    <label class="grp small">Width
      <select class="select sm" [ngModel]="width()" (ngModelChange)="width.set(+$event)" name="width" aria-label="Width">
        <option [ngValue]="2">Fine</option><option [ngValue]="4">Medium</option><option [ngValue]="8">Bold</option><option [ngValue]="14">Marker</option>
      </select>
    </label>
    <label class="checkbox small"><input type="checkbox" [checked]="smoothing()" (change)="smoothing.set(!smoothing())" /> Smoothing</label>
    <div class="grp" role="group" aria-label="History">
      <button type="button" class="btn sm icon" (click)="undo()" [disabled]="!undoStack().length" aria-label="Undo" title="Undo (⌘Z)"><fy-icon name="undo" /></button>
      <button type="button" class="btn sm icon" (click)="redo()" [disabled]="!redoStack().length" aria-label="Redo" title="Redo (⇧⌘Z)"><fy-icon name="redo" /></button>
    </div>
    <div class="grp" role="group" aria-label="View">
      <button type="button" class="btn sm icon" (click)="zoomBy(1 / 1.25)" aria-label="Zoom out"><fy-icon name="zoomOut" /></button>
      <button type="button" class="btn sm mono" (click)="resetView()" aria-label="Reset zoom" title="Reset view">{{ zoomPct() }}%</button>
      <button type="button" class="btn sm icon" (click)="zoomBy(1.25)" aria-label="Zoom in"><fy-icon name="zoomIn" /></button>
    </div>
    <div class="grp">
      <button type="button" class="btn sm" (click)="exportPng()" aria-label="Export PNG"><fy-icon name="download" /> PNG</button>
      <button type="button" class="btn sm" (click)="exportPdf()" aria-label="Export PDF"><fy-icon name="print" /> PDF</button>
    </div>
  </div>
  <div class="wrap" #wrap [style.aspect-ratio]="aspect()" [class.hand]="tool() === 'hand' || spaceDown()" [class.erase]="tool() === 'eraser'">
    <canvas #cv tabindex="0" role="img" aria-label="Sketch canvas"
            [attr.aria-description]="'Drawing area. ' + countLabel() + '. Use the toolbar to change tools; arrow keys pan, plus and minus zoom.'"
            (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up($event)" (pointercancel)="up($event, true)"
            (lostpointercapture)="up($event)" (keydown)="key($event)" (contextmenu)="$event.preventDefault()"></canvas>
  </div>
  <div class="row small muted foot">
    <span data-testid="stroke-count" aria-live="polite">{{ countLabel() }}</span>
    <span>·</span><span class="mono">{{ sizeLabel() }}</span>
    @if (full()) { <span class="chip warning">Stroke limit reached ({{ maxStrokes }})</span> }
    <span class="spacer"></span>
    <span class="hide-touch">Pinch or ⌘/Ctrl + scroll to zoom · two fingers or Hand to pan</span>
  </div>`,
  styles: [`
    :host { display: block; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
    .grp { display: inline-flex; gap: 4px; align-items: center; }
    .btn[aria-pressed='true'] { background: var(--fyr-active-bg); color: var(--fyr-active); border-color: var(--fyr-active); }
    .swatch { width: 28px; height: 28px; border-radius: 50%; border: 2px solid var(--fyr-border); padding: 0; cursor: pointer; }
    .swatch[aria-checked='true'] { outline: 3px solid var(--fyr-focus); outline-offset: 1px; }
    .select.sm { min-height: 32px; padding: 0 8px; }
    .wrap { position: relative; width: 100%; max-height: 70vh; border: 1px solid var(--fyr-border); border-radius: 12px; overflow: hidden;
      background: var(--fyr-surface-2, #f6efe8); touch-action: none; }
    .wrap.hand canvas { cursor: grab; }
    .wrap.erase canvas { cursor: cell; }
    canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: crosshair; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    canvas:focus-visible { outline: 3px solid var(--fyr-focus); outline-offset: -3px; }
    .foot { margin-top: 6px; }
    @media (pointer: coarse) { .swatch { width: 44px; height: 44px; } .btn.sm { min-height: 44px; min-width: 44px; } .hide-touch { display: none; } }
  `],
  host: { '(document:keydown)': 'docKey($event, true)', '(document:keyup)': 'docKey($event, false)' },
})
export class SketchCanvasComponent {
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);

  /** Identity of the note being edited; strokes are (re)loaded when it changes. */
  readonly noteId = input.required<string>();
  readonly sketch = input<SketchData | null | undefined>(null);
  readonly title = input('Sketch');
  readonly changed = output<SketchData>();

  protected readonly colors = INK_COLORS;
  protected readonly maxStrokes = MAX_STROKES;
  protected readonly tool = signal<Tool>('pen');
  protected readonly color = signal(INK_COLORS[0].value);
  protected readonly width = signal(4);
  protected readonly smoothing = signal(true);
  protected readonly spaceDown = signal(false);

  private readonly size = signal({ width: 1200, height: 800 });
  protected readonly strokes = signal<Stroke[]>([]);
  protected readonly undoStack = signal<Stroke[][]>([]);
  protected readonly redoStack = signal<Stroke[][]>([]);
  private readonly zoom = signal(1);
  private tx = 0;
  private ty = 0;

  protected readonly aspect = computed(() => `${this.size().width} / ${this.size().height}`);
  protected readonly zoomPct = computed(() => Math.round(this.zoom() * 100));
  protected readonly countLabel = computed(() => strokeCountLabel(this.strokes().length));
  protected readonly full = computed(() => this.strokes().length >= MAX_STROKES);
  protected readonly sizeLabel = computed(() => formatBytes(sketchBytes(this.data())));

  private readonly cv = viewChild.required<ElementRef<HTMLCanvasElement>>('cv');
  private readonly wrap = viewChild.required<ElementRef<HTMLDivElement>>('wrap');
  private ctx: CanvasRenderingContext2D | null = null;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private raf = 0;

  // gesture state
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private current: Stroke | null = null;
  private drawingPointer: number | null = null;
  private mode: 'none' | 'draw' | 'erase' | 'pan' | 'pinch' = 'none';
  private eraseBefore: Stroke[] | null = null;
  private pinch: { dist: number; mid: { x: number; y: number }; zoom: number; tx: number; ty: number } | null = null;
  private panLast: { x: number; y: number } | null = null;

  constructor() {
    effect(() => {
      this.noteId();
      const s = untracked(() => this.sketch()) ?? emptySketch();
      this.size.set({ width: s.width, height: s.height });
      this.strokes.set(s.strokes.map((x) => ({ ...x, points: [...x.points] })));
      this.undoStack.set([]);
      this.redoStack.set([]);
      this.zoom.set(1);
      this.tx = this.ty = 0;
      this.schedule();
    });
    effect(() => {
      this.strokes();
      this.zoom();
      this.schedule();
    });
    afterNextRender(() => {
      const canvas = this.cv().nativeElement;
      this.ctx = canvas.getContext('2d');
      const ro = new ResizeObserver(() => this.resize());
      ro.observe(this.wrap().nativeElement);
      const wheel = (e: WheelEvent) => this.wheel(e);
      canvas.addEventListener('wheel', wheel, { passive: false });
      // Safari gesture events would otherwise zoom the page during pinch.
      const stop = (e: Event) => e.preventDefault();
      canvas.addEventListener('gesturestart', stop);
      canvas.addEventListener('touchmove', stop, { passive: false });
      this.destroyRef.onDestroy(() => {
        ro.disconnect();
        canvas.removeEventListener('wheel', wheel);
        canvas.removeEventListener('gesturestart', stop);
        canvas.removeEventListener('touchmove', stop);
        cancelAnimationFrame(this.raf);
      });
      this.resize();
    });
  }
  private readonly destroyRef = inject(DestroyRef);

  /** Current sketch data (bounded). */
  data(): SketchData {
    return boundSketch({ ...this.size(), strokes: this.strokes() });
  }

  // ------------------------------------------------------------------ view

  private fit() {
    return this.cssW / this.size().width || 1;
  }

  private resize() {
    const canvas = this.cv().nativeElement;
    const r = this.wrap().nativeElement.getBoundingClientRect();
    this.cssW = r.width;
    this.cssH = r.height;
    this.dpr = Math.min(3, globalThis.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.render();
  }

  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  private render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const canvas = this.cv().nativeElement;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const s = this.fit() * this.zoom() * this.dpr;
    ctx.setTransform(s, 0, 0, s, this.tx * this.dpr, this.ty * this.dpr);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, this.size().width, this.size().height);
    for (const st of this.strokes()) drawStroke(ctx, st);
    if (this.current) drawStroke(ctx, this.current);
  }

  private toSketch(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.cv().nativeElement.getBoundingClientRect();
    const k = this.fit() * this.zoom();
    return { x: (clientX - r.left - this.tx) / k, y: (clientY - r.top - this.ty) / k };
  }

  protected zoomBy(f: number, cx = this.cssW / 2, cy = this.cssH / 2) {
    const z0 = this.zoom();
    const z1 = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z0 * f));
    // keep (cx, cy) anchored
    this.tx = cx - ((cx - this.tx) * z1) / z0;
    this.ty = cy - ((cy - this.ty) * z1) / z0;
    this.zoom.set(z1);
    this.schedule();
  }

  protected resetView() {
    this.tx = this.ty = 0;
    this.zoom.set(1);
    this.schedule();
  }

  private wheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) {
      if (this.zoom() > 1) {
        e.preventDefault();
        this.tx -= e.deltaX;
        this.ty -= e.deltaY;
        this.schedule();
      }
      return;
    }
    e.preventDefault();
    const r = this.cv().nativeElement.getBoundingClientRect();
    this.zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
  }

  // ------------------------------------------------------------------ pointers

  protected down(e: PointerEvent) {
    if (e.button === 2) return;
    e.preventDefault();
    const canvas = this.cv().nativeElement;
    canvas.focus({ preventScroll: true });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers can't be captured */
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size >= 2) {
      // Second finger: switch to pinch/pan, discard the stroke just started.
      this.current = null;
      this.drawingPointer = null;
      if (this.mode === 'erase' && this.eraseBefore) this.finishErase();
      this.mode = 'pinch';
      this.startPinch();
      this.schedule();
      return;
    }
    if (this.tool() === 'hand' || this.spaceDown() || e.button === 1) {
      this.mode = 'pan';
      this.panLast = { x: e.clientX, y: e.clientY };
      return;
    }
    const p = this.toSketch(e.clientX, e.clientY);
    if (this.tool() === 'eraser') {
      this.mode = 'erase';
      this.eraseBefore = this.strokes();
      this.eraseAt(p.x, p.y);
      return;
    }
    if (this.full()) {
      this.toast.error(`This sketch has reached ${MAX_STROKES} strokes. Start a new sketch or erase some strokes.`);
      return;
    }
    this.mode = 'draw';
    this.drawingPointer = e.pointerId;
    this.current = {
      id: newId().slice(0, 8),
      tool: this.tool() === 'highlighter' ? 'highlighter' : 'pen',
      color: this.color(),
      width: this.width(),
      points: [quantizePoint({ ...p, p: pointerPressure(e.pointerType, e.pressure) })],
    };
    this.schedule();
  }

  protected move(e: PointerEvent) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.mode === 'pinch') return this.updatePinch();
    if (this.mode === 'pan' && this.panLast) {
      this.tx += e.clientX - this.panLast.x;
      this.ty += e.clientY - this.panLast.y;
      this.panLast = { x: e.clientX, y: e.clientY };
      this.schedule();
      return;
    }
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const list = events.length ? events : [e];
    if (this.mode === 'erase') {
      for (const ev of list) {
        const p = this.toSketch(ev.clientX, ev.clientY);
        this.eraseAt(p.x, p.y);
      }
      return;
    }
    if (this.mode !== 'draw' || !this.current || e.pointerId !== this.drawingPointer) return;
    for (const ev of list) {
      const raw = this.toSketch(ev.clientX, ev.clientY);
      const pts: StrokePoint[] = this.current.points;
      const last = pts[pts.length - 1];
      const pt: StrokePoint = smoothPoint(last, { ...raw, p: pointerPressure(ev.pointerType || e.pointerType, ev.pressure) }, this.smoothing() ? 0.5 : 0);
      if (!shouldAddPoint(last, pt, 0.6 / this.zoom())) continue;
      pts.push(quantizePoint(pt));
      if (pts.length >= MAX_POINTS_PER_STROKE) {
        // Bounded payload: continue in a new stroke.
        const carry: StrokePoint = pts[pts.length - 1];
        this.commitStroke();
        this.current = { ...this.current!, id: newId().slice(0, 8), points: [carry] };
        if (this.full()) {
          this.current = null;
          this.mode = 'none';
          return;
        }
      }
    }
    this.schedule();
  }

  protected up(e: PointerEvent, cancelled = false) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.mode === 'pinch') {
      if (this.pointers.size < 2) {
        this.pinch = null;
        this.mode = this.pointers.size ? 'none' : 'none';
      } else this.startPinch();
      return;
    }
    if (this.mode === 'draw' && e.pointerId === this.drawingPointer) {
      if (!cancelled) this.commitStroke();
      this.current = null;
      this.drawingPointer = null;
    }
    if (this.mode === 'erase') this.finishErase();
    this.mode = 'none';
    this.panLast = null;
    this.schedule();
  }

  private startPinch() {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return;
    const r = this.cv().nativeElement.getBoundingClientRect();
    this.pinch = {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
      zoom: this.zoom(),
      tx: this.tx,
      ty: this.ty,
    };
  }

  private updatePinch() {
    const g = this.pinch;
    const [a, b] = [...this.pointers.values()];
    if (!g || !a || !b) return;
    const r = this.cv().nativeElement.getBoundingClientRect();
    const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    const z1 = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (g.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist));
    const f = z1 / g.zoom;
    // sketch point under the starting midpoint stays under the moving midpoint (pinch + two-finger pan)
    this.tx = mid.x - (g.mid.x - g.tx) * f;
    this.ty = mid.y - (g.mid.y - g.ty) * f;
    this.zoom.set(z1);
    this.schedule();
  }

  private commitStroke() {
    const s = this.current;
    if (!s || !s.points.length) return;
    this.apply([...this.strokes(), { ...s, points: [...s.points] }]);
  }

  private eraseAt(x: number, y: number) {
    const radius = 8 / (this.fit() * this.zoom());
    const hit = strokesHit(this.strokes(), x, y, radius);
    if (hit.length) this.strokes.set(this.strokes().filter((s) => !hit.includes(s.id)));
  }

  private finishErase() {
    const before = this.eraseBefore;
    this.eraseBefore = null;
    if (before && before.length !== this.strokes().length) {
      this.undoStack.update((u) => [...u.slice(-99), before]);
      this.redoStack.set([]);
      this.emit();
    }
  }

  private apply(next: Stroke[]) {
    this.undoStack.update((u) => [...u.slice(-99), this.strokes()]);
    this.redoStack.set([]);
    this.strokes.set(next);
    this.emit();
  }

  protected undo() {
    const u = this.undoStack();
    if (!u.length) return;
    this.redoStack.update((r) => [...r, this.strokes()]);
    this.strokes.set(u[u.length - 1]);
    this.undoStack.set(u.slice(0, -1));
    this.emit();
  }

  protected redo() {
    const r = this.redoStack();
    if (!r.length) return;
    this.undoStack.update((u) => [...u, this.strokes()]);
    this.strokes.set(r[r.length - 1]);
    this.redoStack.set(r.slice(0, -1));
    this.emit();
  }

  private emit() {
    this.changed.emit(this.data());
  }

  // ------------------------------------------------------------------ keyboard

  protected key(e: KeyboardEvent) {
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod) return;
    const step = 40;
    const pan: Record<string, [number, number]> = { arrowleft: [step, 0], arrowright: [-step, 0], arrowup: [0, step], arrowdown: [0, -step] };
    if (pan[k]) {
      e.preventDefault();
      this.tx += pan[k][0];
      this.ty += pan[k][1];
      this.schedule();
    } else if (k === '+' || k === '=') {
      e.preventDefault();
      this.zoomBy(1.25);
    } else if (k === '-') {
      e.preventDefault();
      this.zoomBy(1 / 1.25);
    } else if (k === '0') this.resetView();
    else if (k === 'p') this.tool.set('pen');
    else if (k === 'h') this.tool.set('highlighter');
    else if (k === 'e') this.tool.set('eraser');
  }

  protected docKey(e: KeyboardEvent, isDown: boolean) {
    if (e.key !== ' ') return;
    if (document.activeElement !== this.cv().nativeElement) {
      if (!isDown) this.spaceDown.set(false);
      return;
    }
    e.preventDefault();
    this.spaceDown.set(isDown);
  }

  // ------------------------------------------------------------------ export

  protected async exportPng() {
    try {
      await this.platform.files.save(`${safeFilename(this.title(), 'sketch')}.png`, 'image/png', sketchPng(this.data()));
    } catch (e) {
      this.toast.error(`Could not export PNG: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  protected async exportPdf() {
    try {
      const bytes = sketchPdf(this.data(), this.title());
      await this.platform.files.save(`${safeFilename(this.title(), 'sketch')}.pdf`, 'application/pdf', bytes);
    } catch (e) {
      this.toast.error(`Could not export PDF: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
