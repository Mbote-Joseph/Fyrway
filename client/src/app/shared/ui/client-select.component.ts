import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { ComboboxComponent } from './combobox.component';
import { clientComboOptions } from './client-options';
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
  imports: [ComboboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="field" [style.flex]="flex()">
      <label [attr.for]="inputId()" [class.sr-only]="hideLabel()">{{ label() }}</label>
      <fy-combobox [inputId]="inputId()" [options]="options()" [(value)]="value" [required]="required()"
                   [invalid]="required() && !value()" [describedBy]="required() && !value() ? inputId() + '-msg' : null"
                   placeholder="Choose a client" />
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

  protected readonly options = computed(() => clientComboOptions(this.store.list('client')(), { currentId: this.value() }));
}
