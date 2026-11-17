import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { newId } from '../../core/data/ids';
import type { PaymentMethod } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';

const SUGGESTIONS: { label: string; hint: string }[] = [
  { label: 'M-Pesa Paybill', hint: 'Paybill number: \nAccount number: invoice number' },
  { label: 'M-Pesa Till (Buy Goods)', hint: 'Till number: ' },
  { label: 'Bank transfer', hint: 'Bank: \nAccount name: \nAccount number / IBAN: \nSWIFT/BIC: \nBranch: ' },
  { label: 'PayPal', hint: 'PayPal e-mail: ' },
  { label: 'Card / payment link', hint: 'Pay online: https://' },
  { label: 'Cash', hint: 'Cash on delivery or at our office.' },
];

/**
 * Saved payment methods (Settings → Invoicing). Stored in the workspace issuer details,
 * so they sync to every device. Saved immediately; no outer "Save" needed.
 * Methods marked "Add to new invoices" are pre-selected on every new invoice.
 */
@Component({
  selector: 'fy-payment-methods-settings',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <section class="card stack" aria-labelledby="pm-h">
    <h2 id="pm-h"><fy-icon name="wallet" /> Payment methods</h2>
    <p class="muted" style="margin:0">Save how clients can pay you once, then pick them on each invoice. Changes here don’t alter invoices already issued.</p>

    @if (methods().length) {
      <ul class="list" aria-label="Saved payment methods">
        @for (m of methods(); track m.id; let i = $index; let last = $last) {
          <li class="pm">
            @if (editing() === m.id) {
              <div class="stack edit">
                <div class="field"><label [for]="'pm-l-' + m.id">Name</label>
                  <input class="input" [id]="'pm-l-' + m.id" [value]="draftLabel()" (input)="draftLabel.set($any($event.target).value)" maxlength="80" /></div>
                <div class="field"><label [for]="'pm-d-' + m.id">Details on the invoice</label>
                  <textarea class="textarea" rows="4" [id]="'pm-d-' + m.id" [value]="draftDetails()" (input)="draftDetails.set($any($event.target).value)" maxlength="2000"></textarea></div>
                <div class="row">
                  <button type="button" class="btn sm primary" (click)="saveEdit(m)" [disabled]="!draftLabel().trim() || !draftDetails().trim()">Save method</button>
                  <button type="button" class="btn sm" (click)="editing.set(null)">Cancel</button>
                </div>
              </div>
            } @else {
              <div class="grow">
                <div class="title">{{ m.label }} @if (m.isDefault) { <span class="chip done no-dot">On new invoices</span> }</div>
                <div class="details small">{{ m.details }}</div>
              </div>
              <div class="row actions">
                <label class="checkbox small"><input type="checkbox" [checked]="!!m.isDefault" (change)="toggleDefault(m)" /> Add to new invoices</label>
                <button type="button" class="btn icon sm ghost" (click)="move(i, -1)" [disabled]="i === 0" [attr.aria-label]="'Move ' + m.label + ' up'"><fy-icon name="arrowUp" [size]="16" /></button>
                <button type="button" class="btn icon sm ghost" (click)="move(i, 1)" [disabled]="last" [attr.aria-label]="'Move ' + m.label + ' down'"><fy-icon name="arrowDown" [size]="16" /></button>
                <button type="button" class="btn sm ghost" (click)="startEdit(m)" [attr.aria-label]="'Edit ' + m.label"><fy-icon name="pen" [size]="16" /> Edit</button>
                <button type="button" class="btn sm ghost danger" (click)="remove(m)" [attr.aria-label]="'Remove ' + m.label"><fy-icon name="trash" [size]="16" /></button>
              </div>
            }
          </li>
        }
      </ul>
    } @else {
      <p class="muted small" style="margin:0">No payment methods yet.</p>
    }

    <div class="stack add" role="group" aria-labelledby="pm-add-h">
      <h3 id="pm-add-h" class="h-sm">Add a payment method</h3>
      <div class="row chips" aria-label="Suggestions">
        @for (s of suggestions; track s.label) {
          <button type="button" class="chip-btn" (click)="suggest(s)">{{ s.label }}</button>
        }
      </div>
      <div class="field"><label for="pm-new-label">Name</label>
        <input id="pm-new-label" class="input" [value]="newLabel()" (input)="newLabel.set($any($event.target).value)" maxlength="80" placeholder="e.g. M-Pesa Paybill" /></div>
      <div class="field"><label for="pm-new-details">Details on the invoice</label>
        <textarea id="pm-new-details" class="textarea" rows="4" [value]="newDetails()" (input)="newDetails.set($any($event.target).value)" maxlength="2000"
                  placeholder="e.g. Paybill 123456, account: your invoice number"></textarea></div>
      <label class="checkbox"><input type="checkbox" [checked]="newDefault()" (change)="newDefault.set(!newDefault())" /> Add to new invoices automatically</label>
      <div><button type="button" class="btn" (click)="add()" [disabled]="!newLabel().trim() || !newDetails().trim()"><fy-icon name="plus" /> Add payment method</button></div>
    </div>
  </section>
  `,
  styles: [`
    h2 { display: flex; align-items: center; gap: 8px; }
    .pm { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: flex-start; padding: 12px 0; border-bottom: 1px solid var(--fyr-border); }
    .pm:last-child { border-bottom: 0; }
    .grow { flex: 1; min-width: 200px; }
    .edit { flex: 1; }
    .details { white-space: pre-line; color: var(--fyr-text-muted); margin-top: 2px; overflow-wrap: anywhere; }
    .actions { gap: 4px; align-items: center; }
    .add { border-top: 1px solid var(--fyr-border); padding-top: 12px; }
    .h-sm { font-size: 0.9375rem; margin: 0; }
    .chips { gap: 6px; }
    .chip-btn { border: 1px solid var(--fyr-border); background: var(--fyr-surface); color: var(--fyr-text); border-radius: 999px; padding: 4px 12px; min-height: 32px; cursor: pointer; font: inherit; font-size: 0.8125rem; }
    .chip-btn:hover { background: var(--fyr-surface-2); }
  `],
})
export class PaymentMethodsSettingsComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly suggestions = SUGGESTIONS;
  protected readonly methods = computed(() => this.store.workspace()?.issuer.paymentMethods ?? []);
  protected readonly editing = signal<string | null>(null);
  protected readonly draftLabel = signal('');
  protected readonly draftDetails = signal('');
  protected readonly newLabel = signal('');
  protected readonly newDetails = signal('');
  protected readonly newDefault = signal(true);

  private write(methods: PaymentMethod[]) {
    const ws = this.store.workspace();
    if (!ws) return;
    this.store.update('workspace', ws.id, { issuer: { ...ws.issuer, paymentMethods: methods } });
  }

  protected suggest(s: { label: string; hint: string }) {
    this.newLabel.set(s.label);
    this.newDetails.set(s.hint);
    setTimeout(() => {
      const el = document.getElementById('pm-new-details') as HTMLTextAreaElement | null;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
  }

  protected add() {
    const label = this.newLabel().trim();
    const details = this.newDetails().trim();
    if (!label || !details) return;
    this.write([...this.methods(), { id: newId(), label, details, isDefault: this.newDefault() }]);
    this.newLabel.set('');
    this.newDetails.set('');
    this.toast.success(`${label} saved. Pick it on any invoice.`);
  }

  protected startEdit(m: PaymentMethod) {
    this.draftLabel.set(m.label);
    this.draftDetails.set(m.details);
    this.editing.set(m.id);
  }

  protected saveEdit(m: PaymentMethod) {
    this.write(this.methods().map((x) => (x.id === m.id ? { ...x, label: this.draftLabel().trim(), details: this.draftDetails().trim() } : x)));
    this.editing.set(null);
    this.toast.success('Payment method saved. Draft invoices pick up the change when you re-select it.');
  }

  protected toggleDefault(m: PaymentMethod) {
    this.write(this.methods().map((x) => (x.id === m.id ? { ...x, isDefault: !x.isDefault } : x)));
  }

  protected move(i: number, dir: -1 | 1) {
    const list = [...this.methods()];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.write(list);
  }

  protected remove(m: PaymentMethod) {
    const before = this.methods();
    this.write(before.filter((x) => x.id !== m.id));
    this.toast.success(`${m.label} removed.`, { label: 'Undo', run: () => this.write(before) });
  }
}
