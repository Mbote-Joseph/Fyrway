import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { addDays, addMonths, startOfWeek, weekDates } from '../../core/domain/dates';
import type { ProjectType } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { TYPE_LABELS, daysBetween, formatDate, localToday } from '../../shared/util/format';
import { CalItem, CalKind, KIND_LABELS, buildCalendarItems } from './calendar-items';

type View = 'month' | 'week' | 'agenda';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

@Component({
  selector: 'fy-calendar',
  imports: [FormsModule, RouterLink, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './calendar.page.html',
  styleUrl: './calendar.page.scss',
})
export class CalendarPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);

  protected readonly weekdays = WEEKDAYS;
  protected readonly kindLabels = KIND_LABELS;
  protected readonly pluralLabels: Record<CalKind, string> = { task: 'Tasks', milestone: 'Milestones', reminder: 'Reminders', invoice: 'Invoice due dates' };
  protected readonly kinds: CalKind[] = ['task', 'milestone', 'reminder', 'invoice'];
  protected readonly typeLabels = TYPE_LABELS;
  protected readonly types = Object.keys(TYPE_LABELS) as ProjectType[];
  protected readonly today = localToday();

  protected readonly view = signal<View>('month');
  protected readonly cursor = signal(this.today);
  protected readonly projectFilter = signal('');
  protected readonly typeFilter = signal<'' | ProjectType>('');
  protected readonly kindFilter = signal<Set<CalKind>>(new Set(this.kinds));

  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  private readonly projectMap = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p])));

  private readonly allItems = computed(() =>
    buildCalendarItems({
      tasks: this.store.list('task')(),
      nodes: this.store.list('wbs_node')(),
      reminders: this.store.list('reminder')(),
      invoices: this.store.list('invoice')(),
      projects: this.projectMap(),
      today: this.today,
    }),
  );

  private readonly items = computed(() => {
    const pid = this.projectFilter();
    const type = this.typeFilter();
    const kinds = this.kindFilter();
    const pm = this.projectMap();
    return this.allItems().filter((i) => {
      if (!kinds.has(i.kind)) return false;
      if (pid && i.projectId !== pid) return false;
      if (type && (!i.projectId || pm.get(i.projectId)?.type !== type)) return false;
      return true;
    });
  });

  private readonly byDate = computed(() => {
    const m = new Map<string, CalItem[]>();
    for (const i of this.items()) {
      const l = m.get(i.date);
      if (l) l.push(i);
      else m.set(i.date, [i]);
    }
    return m;
  });

  protected readonly monthLabel = computed(() => {
    const [y, m] = this.cursor().split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  });

  protected readonly monthWeeks = computed(() => {
    const c = this.cursor();
    const first = c.slice(0, 8) + '01';
    const start = startOfWeek(first);
    const month = c.slice(0, 7);
    const bd = this.byDate();
    const weeks: { date: string; day: number; inMonth: boolean; items: CalItem[] }[][] = [];
    for (let w = 0; w < 6; w++) {
      const row = [];
      for (let d = 0; d < 7; d++) {
        const date = addDays(start, w * 7 + d);
        row.push({ date, day: Number(date.slice(8)), inMonth: date.startsWith(month), items: bd.get(date) ?? [] });
      }
      if (w >= 4 && !row.some((r) => r.inMonth)) break;
      weeks.push(row);
    }
    return weeks;
  });

  protected readonly weekDays = computed(() => {
    const bd = this.byDate();
    return weekDates(this.cursor()).map((date) => ({ date, items: bd.get(date) ?? [] }));
  });

  protected readonly weekLabel = computed(() => {
    const d = weekDates(this.cursor());
    return `${formatDate(d[0])} – ${formatDate(d[6])}`;
  });

  protected readonly agendaDays = computed(() => {
    const start = this.cursor();
    const end = addDays(start, 30);
    const out: { date: string; items: CalItem[] }[] = [];
    for (const [date, items] of [...this.byDate().entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (date >= start && date <= end) out.push({ date, items });
    }
    return out;
  });

  protected readonly overdueCount = computed(() => this.items().filter((i) => i.overdue && i.kind === 'task').length);
  protected readonly selectedItems = computed(() => this.byDate().get(this.cursor()) ?? []);

  protected toggleKind(k: CalKind) {
    const s = new Set(this.kindFilter());
    if (s.has(k)) s.delete(k);
    else s.add(k);
    this.kindFilter.set(s);
  }

  protected step(dir: -1 | 1) {
    const v = this.view();
    if (v === 'month') this.cursor.set(addMonths(this.cursor().slice(0, 8) + '01', dir));
    else if (v === 'week') this.cursor.set(addDays(this.cursor(), 7 * dir));
    else this.cursor.set(addDays(this.cursor(), 30 * dir));
  }

  protected goToday() {
    this.cursor.set(this.today);
  }

  protected dayLabel(date: string) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  protected shortDay(date: string) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  protected cellLabel(cell: { date: string; items: CalItem[] }) {
    const n = cell.items.length;
    const titles = cell.items.slice(0, 3).map((i) => i.title).join(', ');
    const more = n > 3 ? `, and ${n - 3} more` : '';
    return `${this.dayLabel(cell.date)}${cell.date === this.today ? ', today' : ''}: ${n ? `${n} item${n === 1 ? '' : 's'}: ${titles}${more}` : 'nothing scheduled'}`;
  }

  protected kindLabel(i: CalItem) {
    return KIND_LABELS[i.kind];
  }

  protected itemLabel(i: CalItem) {
    const bits = [KIND_LABELS[i.kind]];
    if (i.kind === 'task') bits.push(i.tentative ? 'tentative' : 'committed');
    if (i.done) bits.push('done');
    if (i.overdue) bits.push('overdue');
    return `${i.title} (${bits.join(', ')})${i.time ? ' at ' + i.time : ''}`;
  }

  /** Roving tabindex grid navigation: arrows ±1/±7 days, Home/End week, PageUp/PageDown month, Enter opens day. */
  protected onGridKey(e: KeyboardEvent) {
    const c = this.cursor();
    let next: string | null = null;
    switch (e.key) {
      case 'ArrowLeft': next = addDays(c, -1); break;
      case 'ArrowRight': next = addDays(c, 1); break;
      case 'ArrowUp': next = addDays(c, -7); break;
      case 'ArrowDown': next = addDays(c, 7); break;
      case 'Home': next = startOfWeek(c); break;
      case 'End': next = addDays(startOfWeek(c), 6); break;
      case 'PageUp': next = addMonths(c, -1); break;
      case 'PageDown': next = addMonths(c, 1); break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        this.focusDetails();
        return;
      default:
        return;
    }
    e.preventDefault();
    this.cursor.set(next);
    this.focusCell(next);
  }

  protected selectDay(date: string) {
    this.cursor.set(date);
  }

  private focusCell(date: string) {
    setTimeout(() => (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus());
  }

  private focusDetails() {
    setTimeout(() => (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>('#cal-day-details')?.focus());
  }

  protected open(i: CalItem, e?: Event) {
    e?.stopPropagation();
    void this.router.navigateByUrl(i.link);
  }

  /** Move a task's due date; the start date keeps its offset. */
  protected moveTask(i: CalItem, to: string) {
    const t = i.task ? this.store.get('task', i.task.id) : undefined;
    if (!t || !to || !t.dueDate || to === t.dueDate) return;
    const delta = daysBetween(t.dueDate, to);
    const prev = { dueDate: t.dueDate, startDate: t.startDate ?? null };
    this.store.update('task', t.id, { dueDate: to, startDate: t.startDate ? addDays(t.startDate, delta) : t.startDate });
    this.toast.success(`“${t.title}” moved to ${formatDate(to)}.`, { label: 'Undo', run: () => this.store.update('task', t.id, prev) });
  }
}
