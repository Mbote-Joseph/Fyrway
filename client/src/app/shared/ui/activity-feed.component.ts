import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import type { ActivityEvent } from '../../core/model/types';
import { STATUS_LABELS, formatDateTime } from '../util/format';

const LABELS: Partial<Record<ActivityEvent['type'], string>> = {
  created: 'Created',
  deleted: 'Moved to trash',
  restored: 'Restored',
  status_changed: 'Status',
  blocked: 'Blocked',
  unblocked: 'Unblocked',
  feedback_requested: 'Feedback requested',
  feedback_resolved: 'Feedback resolved',
  requirement_changed: 'Requirement changed',
  wip_override: 'WIP limit overridden',
  rescheduled: 'Rescheduled',
  baseline_captured: 'Baseline captured',
  invoice_issued: 'Invoice issued',
  payment_recorded: 'Payment recorded',
  comment: 'Comment',
  archived: 'Archived',
  handoff_missed: 'Missed handoff',
};

/** Activity feed for an entity or a whole project, newest first. */
@Component({
  selector: 'fy-activity',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (events().length === 0) {
      <p class="muted">No activity yet.</p>
    } @else {
      <ol class="list" aria-label="Activity">
        @for (e of events(); track e.id) {
          <li class="row" style="padding: 8px 0; align-items: flex-start; flex-wrap: nowrap">
            <span class="dot" [style.background]="color(e)" style="margin-top: 6px" aria-hidden="true"></span>
            <div class="grow" style="min-width:0">
              <div><strong>{{ label(e) }}</strong> {{ detail(e) }}</div>
              <div class="muted small"><span class="mono">{{ when(e.at) }}</span> · {{ e.actor }}</div>
            </div>
          </li>
        }
      </ol>
    }`,
})
export class ActivityFeedComponent {
  private readonly store = inject(StoreService);
  readonly entityId = input<string | null>(null);
  readonly projectId = input<string | null>(null);
  readonly limit = input(50);

  protected readonly events = computed(() => {
    const eid = this.entityId();
    const pid = this.projectId();
    return this.store
      .list('event')()
      .filter((e) => (eid ? e.entityId === eid : pid ? e.projectId === pid : true))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, this.limit());
  });

  protected label(e: ActivityEvent) {
    return LABELS[e.type] ?? e.type;
  }

  protected detail(e: ActivityEvent) {
    if (e.type === 'status_changed') {
      const f = STATUS_LABELS[e.from as keyof typeof STATUS_LABELS] ?? e.from;
      const t = STATUS_LABELS[e.to as keyof typeof STATUS_LABELS] ?? e.to;
      return `${e.message ? '“' + e.message + '” ' : ''}${f} → ${t}`;
    }
    if (e.type === 'rescheduled') return `${e.message ?? ''}: ${e.from} ⇒ ${e.to}`;
    return e.message ? `— ${e.message}` : '';
  }

  protected color(e: ActivityEvent) {
    if (e.type === 'blocked' || e.type === 'deleted' || e.type === 'handoff_missed') return 'var(--fyr-blocked)';
    if (e.type === 'status_changed' && e.to === 'done') return 'var(--fyr-complete)';
    if (e.type === 'requirement_changed' || e.type === 'wip_override') return 'var(--fyr-due-soon)';
    return 'var(--fyr-active)';
  }

  protected when(iso: string) {
    return formatDateTime(iso);
  }
}
