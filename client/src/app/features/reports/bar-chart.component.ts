import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { labelEvery } from './report-utils';

export interface ChartSeries {
  name: string;
  /** Brand palette color for the bars. */
  color: string;
  values: number[];
  /** Draw as a line (e.g. capacity) instead of bars. */
  line?: boolean;
}

/** Brand data-viz palette (Ember, Glow, Brick and the theme's blue, which stays visible on dark cards) — always paired with text labels. */
export const VIZ = { ember: '#FF755F', glow: '#FFC475', brick: '#9F342E', active: 'var(--fyr-active)', ink: '#211725' };

const W = 640;
const H = 220;
const PAD = { l: 44, r: 12, t: 12, b: 44 };

/**
 * Simple accessible SVG bar/line chart. The SVG has a text summary for screen
 * readers and a "Show as table" toggle provides the full data alternative.
 */
@Component({
  selector: 'fy-bar-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <figure class="chart">
      <div class="row between">
        <figcaption><strong>{{ title() }}</strong>@if (unit()) { <span class="muted small"> ({{ unit() }})</span> }</figcaption>
        <button type="button" class="btn ghost sm" (click)="asTable.set(!asTable())" [attr.aria-pressed]="asTable()">
          {{ asTable() ? 'Show as chart' : 'Show as table' }}
        </button>
      </div>
      @if (asTable() || categories().length === 0) {
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">{{ title() }}</caption>
            <thead><tr><th scope="col">{{ categoryLabel() }}</th>@for (s of series(); track s.name) { <th scope="col" class="num">{{ s.name }}</th> }</tr></thead>
            <tbody>
              @for (c of categories(); track $index; let i = $index) {
                <tr><th scope="row">{{ c }}</th>@for (s of series(); track s.name) { <td class="num mono">{{ fmt(s.values[i]) }}</td> }</tr>
              } @empty {
                <tr><td [attr.colspan]="series().length + 1" class="muted">No data in this window.</td></tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="summary()" preserveAspectRatio="xMidYMid meet">
          @for (t of ticks(); track t.v) {
            <line [attr.x1]="pad.l" [attr.x2]="w - pad.r" [attr.y1]="t.y" [attr.y2]="t.y" class="grid" />
            <text [attr.x]="pad.l - 6" [attr.y]="t.y + 4" text-anchor="end" class="tick">{{ fmt(t.v) }}</text>
          }
          @for (b of bars(); track b.key) {
            <rect [attr.x]="b.x" [attr.y]="b.y" [attr.width]="b.w" [attr.height]="b.h" [attr.fill]="b.color" rx="2">
              <title>{{ b.label }}</title>
            </rect>
          }
          @for (l of lines(); track l.name) {
            <polyline [attr.points]="l.points" fill="none" [attr.stroke]="l.color" stroke-width="2.5" stroke-dasharray="6 4" />
          }
          @for (c of labels(); track $index) {
            <text [attr.x]="c.x" [attr.y]="h - pad.b + 16" text-anchor="middle" class="tick">{{ c.text }}</text>
          }
        </svg>
        <ul class="legend" aria-hidden="true">
          @for (s of series(); track s.name) {
            <li><span class="swatch" [class.line]="s.line" [style.background]="s.color"></span>{{ s.name }}</li>
          }
        </ul>
      }
    </figure>
  `,
  styles: `
    .chart { margin: 0; display: flex; flex-direction: column; gap: var(--fyr-space-8); }
    svg { width: 100%; height: auto; max-height: 260px; }
    .grid { stroke: var(--fyr-border); stroke-width: 1; }
    .tick { fill: var(--fyr-text-muted); font: 11px var(--fyr-font-numeric); }
    .legend { display: flex; flex-wrap: wrap; gap: var(--fyr-space-12); list-style: none; margin: 0; padding: 0; font-size: 0.8125rem; }
    .legend li { display: inline-flex; align-items: center; gap: 6px; }
    .swatch { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
    .swatch.line { height: 3px; border-radius: 0; }
    .small { font-size: 0.8125rem; }
  `,
})
export class BarChartComponent {
  readonly title = input.required<string>();
  readonly categories = input.required<string[]>();
  readonly series = input.required<ChartSeries[]>();
  readonly unit = input('');
  readonly categoryLabel = input('Category');
  readonly asTable = signal(false);

  protected readonly w = W;
  protected readonly h = H;
  protected readonly pad = PAD;

  private readonly max = computed(() => {
    let m = 0;
    for (const s of this.series()) for (const v of s.values) m = Math.max(m, v);
    return niceMax(m);
  });

  protected readonly ticks = computed(() => {
    const max = this.max();
    return [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: round(max * f), y: this.y(max * f) }));
  });

  private y(v: number): number {
    const inner = H - PAD.t - PAD.b;
    return PAD.t + inner - (this.max() ? (v / this.max()) * inner : 0);
  }

  private slot = computed(() => (W - PAD.l - PAD.r) / Math.max(1, this.categories().length));

  protected readonly bars = computed(() => {
    const barSeries = this.series().filter((s) => !s.line);
    const slot = this.slot();
    const gw = slot * 0.75;
    const bw = gw / Math.max(1, barSeries.length);
    const out: { key: string; x: number; y: number; w: number; h: number; color: string; label: string }[] = [];
    this.categories().forEach((c, i) => {
      barSeries.forEach((s, j) => {
        const v = s.values[i] ?? 0;
        const y = this.y(v);
        out.push({
          key: `${i}-${j}`,
          x: PAD.l + i * slot + (slot - gw) / 2 + j * bw,
          y,
          w: Math.max(1, bw - 2),
          h: Math.max(0, H - PAD.b - y),
          color: s.color,
          label: `${c} · ${s.name}: ${this.fmt(v)}${this.unit() ? ' ' + this.unit() : ''}`,
        });
      });
    });
    return out;
  });

  protected readonly lines = computed(() => {
    const slot = this.slot();
    return this.series()
      .filter((s) => s.line)
      .map((s) => ({
        name: s.name,
        color: s.color,
        points: this.categories()
          .map((_, i) => `${PAD.l + i * slot + slot / 2},${this.y(s.values[i] ?? 0)}`)
          .join(' '),
      }));
  });

  protected readonly labels = computed(() => {
    const slot = this.slot();
    const cats = this.categories();
    const every = labelEvery(cats, slot);
    // Counted from the end, so the latest period is always named.
    return cats.map((c, i) => ({ x: PAD.l + i * slot + slot / 2, text: (cats.length - 1 - i) % every === 0 ? c : '' }));
  });

  protected readonly summary = computed(() => {
    const parts = this.series().map((s) => {
      const total = round(s.values.reduce((a, b) => a + b, 0));
      return `${s.name} total ${this.fmt(total)}`;
    });
    return `${this.title()}: ${this.categories().length} ${this.categoryLabel().toLowerCase()} values. ${parts.join('; ')}. Use "Show as table" for every value.`;
  });

  protected fmt(v: number): string {
    return String(round(v));
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function niceMax(m: number): number {
  if (m <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(m));
  const n = m / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 5 ? 5 : 10;
  return step * p;
}
