import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink, type Params } from '@angular/router';

export interface ChartRow {
  id: string;
  label: string;
  value: number;
  /** Value as shown, e.g. "1.7 days". */
  text: string;
  /** Where the name leads (optional). */
  link?: unknown[];
  queryParams?: Params;
}

/** Rows before "Show all". */
const FIRST = 10;

/**
 * Horizontal bars for long names: each row is its full name (wrapping, never cut),
 * a bar and its value, so nothing depends on an axis or on hovering.
 */
@Component({
  selector: 'fy-row-chart',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <figure class="chart">
      <div class="row between">
        <figcaption><strong>{{ title() }}</strong>&ngsp;<span class="muted small">({{ note() }})</span></figcaption>
        @if (rows().length) {
          <button type="button" class="btn ghost sm" (click)="asTable.set(!asTable())" [attr.aria-pressed]="asTable()">
            {{ asTable() ? 'Show as chart' : 'Show as table' }}
          </button>
        }
      </div>
      @if (rows().length === 0) {
        <p class="muted">{{ emptyText() }}</p>
      } @else if (asTable()) {
        <div class="table-wrap">
          <table class="table">
            <caption class="sr-only">{{ title() }}</caption>
            <thead><tr><th scope="col">{{ rowLabel() }}</th><th scope="col" class="num">{{ valueLabel() }}</th></tr></thead>
            <tbody>
              @for (r of rows(); track r.id) { <tr><th scope="row">{{ r.label }}</th><td class="num mono">{{ r.text }}</td></tr> }
            </tbody>
          </table>
        </div>
      } @else {
        <ul class="rows" [attr.aria-label]="title()">
          @for (r of shown(); track r.id) {
            <li [title]="r.label + ': ' + r.text">
              @if (r.link) { <a class="name" [routerLink]="r.link" [queryParams]="r.queryParams">{{ r.label }}</a> }
              @else { <span class="name">{{ r.label }}</span> }
              <span class="plot">
                <span class="bar" aria-hidden="true" [style.--share]="pct(r.value) / 100"></span>
                <span class="value mono">{{ r.text }}</span>
              </span>
            </li>
          }
        </ul>
        @if (rows().length > first) {
          <div><button type="button" class="btn ghost sm" (click)="all.set(!all())">{{ all() ? 'Show the first ' + first : 'Show all ' + rows().length }}</button></div>
        }
      }
    </figure>
  `,
  styles: `
    .chart { margin: 0; display: flex; flex-direction: column; gap: var(--fyr-space-12); }
    .small { font-size: 0.8125rem; }
    .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    li { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: var(--fyr-space-16); align-items: center; }
    .name { color: var(--fyr-text); font-size: 0.875rem; line-height: 1.35; overflow-wrap: anywhere; text-decoration: none; }
    a.name:hover, a.name:focus-visible { text-decoration: underline; }
    .plot { display: flex; align-items: center; gap: var(--fyr-space-8); min-width: 0; border-left: 1px solid var(--fyr-border); }
    /* The value sits at the end of its bar; the longest bar leaves room for it. */
    .bar { flex: none; width: calc((100% - 6rem) * var(--share)); min-width: 3px; height: 16px; border-radius: 0 4px 4px 0; background: var(--fyr-action); }
    .value { flex: none; font-size: 0.8125rem; color: var(--fyr-text); white-space: nowrap; }
    @media (max-width: 640px) { li { grid-template-columns: minmax(0, 1fr); gap: 4px; } }
    @media (forced-colors: active) { .bar { background: CanvasText; forced-color-adjust: none; } }
  `,
})
export class RowChartComponent {
  readonly title = input.required<string>();
  readonly rows = input.required<ChartRow[]>();
  /** What the bars measure and their order, shown after the title. */
  readonly note = input('');
  readonly rowLabel = input('Item');
  readonly valueLabel = input('Value');
  readonly emptyText = input('No data in this window.');

  protected readonly first = FIRST;
  protected readonly asTable = signal(false);
  protected readonly all = signal(false);
  protected readonly shown = computed(() => (this.all() ? this.rows() : this.rows().slice(0, FIRST)));
  private readonly max = computed(() => Math.max(0, ...this.rows().map((r) => r.value)));

  protected pct(v: number): number {
    const max = this.max();
    return max > 0 ? (v / max) * 100 : 0;
  }
}
