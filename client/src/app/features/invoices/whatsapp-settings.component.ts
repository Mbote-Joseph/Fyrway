import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { DEFAULT_TEMPLATES, PLACEHOLDER_HELP, renderMessage, whatsappSettings, type MessageKind } from '../../core/domain/messages';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { localToday } from '../../shared/util/format';

const KINDS: { kind: MessageKind; label: string; key: 'invoiceTemplate' | 'reminderTemplate' | 'receiptTemplate' | 'quoteTemplate' }[] = [
  { kind: 'invoice', label: 'Sending an invoice', key: 'invoiceTemplate' },
  { kind: 'reminder', label: 'Payment reminder', key: 'reminderTemplate' },
  { kind: 'receipt', label: 'Receipt after payment', key: 'receiptTemplate' },
  { kind: 'quote', label: 'Sending a quote', key: 'quoteTemplate' },
];

/** Settings → Invoicing → WhatsApp: optional buttons and the message templates. Saved immediately. */
@Component({
  selector: 'fy-whatsapp-settings',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <section class="card stack" aria-labelledby="wa-set-h">
    <h2 id="wa-set-h"><fy-icon name="whatsapp" /> WhatsApp messages</h2>
    <label class="checkbox"><input type="checkbox" [checked]="s().enabled" (change)="setEnabled(!s().enabled)" />
      Show “Send / Remind on WhatsApp” buttons on invoices and receipts</label>
    <p class="muted small" style="margin:0">Optional. Fyrway prepares the message and opens WhatsApp; nothing is ever sent by itself.</p>
    @if (s().enabled) {
      @for (k of kinds; track k.kind) {
        <div class="field">
          <label [for]="'wa-t-' + k.kind">{{ k.label }}</label>
          <textarea class="textarea" rows="5" [id]="'wa-t-' + k.kind" [value]="s()[k.key]" (change)="save(k.key, $any($event.target).value)"></textarea>
          <div class="row between">
            <details class="small"><summary>Preview</summary><pre class="preview">{{ preview(k.kind) }}</pre></details>
            <button type="button" class="btn sm ghost" (click)="save(k.key, '')" [disabled]="s()[k.key] === defaults[k.kind]" [attr.aria-label]="'Reset message: ' + k.label">Reset message</button>
          </div>
        </div>
      }
      <details class="small">
        <summary>Words you can use in templates</summary>
        <ul class="ph">@for (p of help; track p.key) { <li><code>{{ p.key }}</code> — {{ p.meaning }}</li> }</ul>
      </details>
    }
  </section>
  `,
  styles: [`
    h2 { display: flex; align-items: center; gap: 8px; }
    .preview { white-space: pre-wrap; font-family: inherit; background: var(--fyr-surface-2); border-radius: 8px; padding: 10px 12px; margin: 6px 0 0; }
    .ph { margin: 6px 0 0; padding-left: 18px; }
    summary { cursor: pointer; min-height: 32px; display: inline-flex; align-items: center; }
  `],
})
export class WhatsAppSettingsComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly kinds = KINDS;
  protected readonly help = PLACEHOLDER_HELP;
  protected readonly defaults = DEFAULT_TEMPLATES;
  protected readonly s = computed(() => whatsappSettings(this.store.workspace()?.issuer));
  private readonly tick = signal(0);

  private write(patch: Record<string, unknown>) {
    const ws = this.store.workspace();
    if (!ws) return;
    this.store.update('workspace', ws.id, { issuer: { ...ws.issuer, whatsapp: { ...(ws.issuer.whatsapp ?? {}), ...patch } } });
    this.tick.update((n) => n + 1);
  }
  protected setEnabled(on: boolean) {
    this.write({ enabled: on });
  }
  protected save(key: string, value: string) {
    this.write({ [key]: value.trim() ? value : '' });
    this.toast.show(value.trim() ? 'Template saved.' : 'Template reset to default.');
  }
  protected preview(kind: MessageKind): string {
    const s = this.s();
    const issuer = this.store.workspace()?.issuer;
    const t = kind === 'invoice' ? s.invoiceTemplate : kind === 'reminder' ? s.reminderTemplate : kind === 'quote' ? s.quoteTemplate : s.receiptTemplate;
    const today = localToday();
    return renderMessage(t, {
      clientName: 'Saeed Alkhanbouli',
      number: `${issuer?.invoicePrefix || 'FYR'}-0007`,
      currency: issuer?.defaultCurrency ?? 'USD',
      total: '950.00',
      balance: '450.00',
      dueDate: kind === 'reminder' ? addDays(today, -5) : addDays(today, 14),
      today,
      business: issuer?.businessName || 'Your business',
      paymentMethods: (issuer?.paymentMethods ?? []).filter((m) => m.isDefault),
      paidAmount: '500.00',
      paidDate: today,
      deposit: kind === 'quote' ? '285.00' : null,
    });
  }
}

function addDays(d: string, n: number): string {
  const t = Date.parse(`${d}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}
