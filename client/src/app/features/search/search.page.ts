import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, inject, linkedSignal, signal, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { StoreService } from '../../core/data/store.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { SearchService } from './search.service';
import { SearchDocType, SearchResult, highlight } from './search-index';

const GROUPS: { type: SearchDocType; label: string }[] = [
  { type: 'project', label: 'Projects' },
  { type: 'task', label: 'Tasks' },
  { type: 'requirement', label: 'Requirements' },
  { type: 'note', label: 'Notes' },
  { type: 'client', label: 'Clients' },
  { type: 'invoice', label: 'Invoices' },
  { type: 'learning_objective', label: 'Learning objectives' },
  { type: 'skill', label: 'Skills' },
];

@Component({
  selector: 'fy-search',
  imports: [FormsModule, RouterLink, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <header class="page-header"><h1>Search</h1></header>
    <form class="row" role="search" (submit)="$event.preventDefault(); submit()" style="margin-bottom:16px">
      <div class="field" style="flex:3;min-width:220px">
        <label for="search-q">Search everything</label>
        <input id="search-q" class="input" type="search" name="q" [ngModel]="q()" (ngModelChange)="setQuery($event)"
               autocomplete="off" placeholder="Projects, tasks, requirements, notes, clients, invoices" />
      </div>
      <div class="field" style="flex:1;min-width:140px">
        <label for="search-type">Type</label>
        <select id="search-type" class="select" name="type" [ngModel]="type()" (ngModelChange)="type.set($event)">
          <option value="">All types</option>
          @for (g of groups; track g.type) { <option [value]="g.type">{{ g.label }}</option> }
        </select>
      </div>
      <div class="field" style="flex:1;min-width:160px">
        <label for="search-project">Project</label>
        <select id="search-project" class="select" name="project" [ngModel]="project()" (ngModelChange)="project.set($event)">
          <option value="">All projects</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select>
      </div>
    </form>

    @if (!q().trim()) {
      <fy-empty icon="search" title="Search your work" message="Type to search titles, typed notes and client or invoice details. Everything is indexed on this device, so search works offline." />
    } @else if (flat().length === 0) {
      <fy-empty icon="search" [title]="'No results for “' + q().trim() + '”'" message="Try fewer words or another type filter. Sketches are found by title and tags." />
    } @else {
      <p class="muted small" aria-live="polite">{{ flat().length }} result{{ flat().length === 1 ? '' : 's' }}. Use ↑ and ↓ to move, Enter to open.</p>
      <div class="stack-lg">
        @for (g of grouped(); track g.type) {
          <section class="card" [attr.aria-labelledby]="'sg-' + g.type">
            <h2 [id]="'sg-' + g.type" class="eyebrow" style="margin:0 0 8px">{{ g.label }} ({{ g.hits.length }})</h2>
            <ul class="list">
              @for (h of g.hits; track h.doc.key) {
                <li>
                  <a #resultLink class="list-item" [class.active-result]="active() === h.idx" [routerLink]="h.doc.route" [queryParams]="h.doc.query ?? null"
                     (focus)="active.set(h.idx)">
                    <div class="grow">
                      <div class="title">@for (p of h.titleParts; track $index) {<span [class.hl]="p.m">{{ p.t }}</span>}</div>
                      @if (h.snippetParts.length > 1 || h.snippetParts[0]?.t) {
                        <div class="meta">@for (p of h.snippetParts; track $index) {<span [class.hl]="p.m">{{ p.t }}</span>}</div>
                      }
                      @if (h.doc.meta) { <div class="meta">{{ h.doc.meta }}</div> }
                    </div>
                  </a>
                </li>
              }
            </ul>
          </section>
        }
      </div>
    }
  </div>`,
  styles: [`
    span.hl { background: var(--fyr-due-soon-bg); color: var(--fyr-text); border-radius: 3px; padding: 0 1px; }
    .active-result { background: var(--fyr-surface-2); outline: 2px solid var(--fyr-focus); outline-offset: -2px; }
  `],
})
export class SearchPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly store = inject(StoreService);
  private readonly search = inject(SearchService);
  protected readonly groups = GROUPS;
  private readonly links = viewChildren<ElementRef<HTMLAnchorElement>>('resultLink');

  private readonly qParam = toSignal(this.route.queryParamMap.pipe(map((m) => m.get('q') ?? '')), { initialValue: '' });
  protected readonly q = linkedSignal(() => this.qParam());
  protected readonly type = signal<'' | SearchDocType>('');
  protected readonly project = signal('');
  protected readonly active = signal(-1);
  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));

  protected readonly hits = computed(() => {
    const t = this.type();
    return this.search.search(this.q(), { types: t ? [t] : undefined, projectId: this.project() || null });
  });

  protected readonly grouped = computed(() => {
    const q = this.q();
    let idx = 0;
    const out: { type: SearchDocType; label: string; hits: { doc: SearchResult; idx: number; titleParts: ReturnType<typeof highlight>; snippetParts: ReturnType<typeof highlight> }[] }[] = [];
    for (const g of GROUPS) {
      const hs = this.hits().filter((h) => h.type === g.type);
      if (!hs.length) continue;
      out.push({ ...g, hits: hs.map((h) => ({ doc: h, idx: 0, titleParts: highlight(h.title, q), snippetParts: highlight(h.snippet, q) })) });
    }
    for (const g of out) for (const h of g.hits) h.idx = idx++;
    return out;
  });

  protected readonly flat = computed(() => this.grouped().flatMap((g) => g.hits));

  protected setQuery(v: string) {
    this.q.set(v);
    this.active.set(-1);
  }

  protected submit() {
    const q = this.q().trim();
    void this.router.navigate([], { relativeTo: this.route, queryParams: q ? { q } : {}, replaceUrl: true });
  }

  /** ↑/↓ move through results (also from the shell search box); Enter opens the active one. */
  @HostListener('document:keydown', ['$event'])
  protected onKey(e: KeyboardEvent) {
    const n = this.flat().length;
    if (!n) return;
    const target = e.target as HTMLElement | null;
    const inSearchField = !!target && (target.id === 'global-search' || target.id === 'search-q');
    const inResult = !!target?.closest?.('a.list-item');
    if (!inSearchField && !inResult) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const cur = this.active();
      const next = e.key === 'ArrowDown' ? Math.min(n - 1, cur + 1) : Math.max(0, cur - 1);
      this.active.set(next);
      this.links()[next]?.nativeElement.focus();
    } else if (e.key === 'Enter' && inSearchField && this.active() >= 0) {
      e.preventDefault();
      const h = this.flat()[this.active()];
      if (h) void this.router.navigate([h.doc.route], { queryParams: h.doc.query ?? {} });
    }
  }
}
