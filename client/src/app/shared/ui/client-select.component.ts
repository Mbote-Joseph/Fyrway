import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { CLIENT_KIND_LABELS } from '../../core/data/defaults';
import type { Client } from '../../core/model/types';

/** Clients offered for tasks: "Me (personal)" first, then active clients by name (plus the current one if archived). */
export function taskClientOptions(clients: readonly Client[], currentId?: string | null): Client[] {
  return clients
    .filter((c) => !c.archivedAt || c.id === currentId)
    .sort((a, b) => Number(b.kind === 'self') - Number(a.kind === 'self') || a.name.localeCompare(b.name));
}

/**
 * Client picker for tasks. Every task belongs to a client; when `required` and empty,
 * a clear message explains why saving is disabled.
 */
@Component({
  selector: 'fy-client-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="field" [style.flex]="flex()">
      <label [attr.for]="inputId()" [class.sr-only]="hideLabel()">{{ label() }}</label>
      <select [id]="inputId()" class="select" [attr.aria-invalid]="required() && !value() ? 'true' : null"
              [attr.aria-describedby]="required() && !value() ? inputId() + '-msg' : null"
              (change)="value.set($any($event.target).value)">
        <option value="" [selected]="!value()">Choose a client</option>
        @for (c of options(); track c.id) {
          <option [value]="c.id" [selected]="c.id === value()">{{ c.name }}{{ c.kind === 'group' ? ' (' + kindLabels.group + ')' : '' }}</option>
        }
      </select>
      @if (required() && !value()) {
        <span class="hint" [class.sr-only]="hideLabel()" [id]="inputId() + '-msg'">Choose who this task is for (a client, or "Me (personal)" for your own work).</span>
      }
    </div>
  `,
})
export class ClientSelectComponent {
  private readonly store = inject(StoreService);
  readonly inputId = input('task-client');
  readonly label = input('Client');
  readonly required = input(true);
  readonly flex = input<string | null>(null);
  readonly hideLabel = input(false);
  readonly value = model<string>('');

  protected readonly kindLabels = CLIENT_KIND_LABELS;
  protected readonly options = computed(() => taskClientOptions(this.store.list('client')(), this.value()));
}
