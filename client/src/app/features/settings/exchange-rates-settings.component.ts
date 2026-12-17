import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { isValidDecimal, parseDecimal } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';

/**
 * Settings → Invoicing → Main currency: rates for combined "about" totals in reports.
 * Invoices are never converted; each keeps its own currency.
 */
@Component({
  selector: 'fy-exchange-rates',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="fx-h">
      <h2 id="fx-h">Main currency and exchange rates</h2>
      <p class="muted small" style="margin:0">Reports add your currencies together in your main currency, using the rates you set here (e.g. 1 USD = 129.50 KES). Invoices always stay in their own currency.</p>
      <div class="row">
        <div class="field"><label for="fx-base">Main currency</label>
          <select id="fx-base" class="select" [ngModel]="base()" (ngModelChange)="base.set($event)">
            @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
          </select></div>
        @for (c of others(); track c) {
          <div class="field"><label [for]="'fx-' + c">1 {{ c }} =</label>
            <div class="row" style="gap:6px; flex-wrap: nowrap"><input [id]="'fx-' + c" class="input mono" inputmode="decimal" style="width: 130px" [ngModel]="rates()[c] ?? ''" (ngModelChange)="setRate(c, $event)" placeholder="0.00" [attr.aria-invalid]="!rateOk(c)" /><span class="mono">{{ base() }}</span></div>
            @if (!rateOk(c)) { <span class="error">Use a number above zero, like 129.50.</span> }</div>
        }
      </div>
      <div class="row"><button type="button" class="btn" (click)="save()" [disabled]="!allOk()">Save rates</button>
        @if (savedAt()) { <span class="muted small">Saved.</span> }</div>
    </section>
  `,
})
export class ExchangeRatesSettingsComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly currencies = CURRENCIES;
  protected readonly base = signal<CurrencyCode>('KES');
  protected readonly rates = signal<Partial<Record<CurrencyCode, string>>>({});
  protected readonly savedAt = signal(false);
  protected readonly others = computed(() => CURRENCIES.filter((c) => c !== this.base()));
  private loadedFor = '';

  constructor() {
    effect(() => {
      const ws = this.store.workspace();
      if (!ws || this.loadedFor === ws.id) return;
      this.loadedFor = ws.id;
      this.base.set(ws.settings.baseCurrency ?? ws.issuer.defaultCurrency);
      this.rates.set({ ...(ws.settings.exchangeRates ?? {}) });
    });
  }

  protected setRate(c: CurrencyCode, v: string) {
    this.savedAt.set(false);
    this.rates.update((r) => ({ ...r, [c]: v.trim().replace(/,/g, '') }));
  }
  protected rateOk(c: CurrencyCode): boolean {
    const v = this.rates()[c];
    return !v || (isValidDecimal(v) && parseDecimal(v, 6) > 0n);
  }
  protected allOk() {
    return this.others().every((c) => this.rateOk(c));
  }

  protected save() {
    const ws = this.store.workspace();
    if (!ws || !this.allOk()) return;
    const clean: Partial<Record<CurrencyCode, string>> = {};
    for (const c of this.others()) {
      const v = this.rates()[c];
      if (v) clean[c] = v;
    }
    this.store.update('workspace', ws.id, { settings: { ...ws.settings, baseCurrency: this.base(), exchangeRates: clean } });
    this.savedAt.set(true);
    this.toast.success('Exchange rates saved.');
  }
}
