import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FYRWAY_INVOICE_LOGO } from '../../core/domain/brand-logo';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM } from '../../core/platform/platform';
import { ToastService } from '../../shared/ui/toast.service';
import { formatInvoiceNumber } from '../../core/domain/invoice';
import { isValidDecimal } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode, type IssuerDetails } from '../../core/model/types';
import { PaymentMethodsSettingsComponent } from '../invoices/payment-methods-settings.component';
import { WhatsAppSettingsComponent } from '../invoices/whatsapp-settings.component';
import { ExchangeRatesSettingsComponent } from './exchange-rates-settings.component';

export const MAX_LOGO_BYTES = 200 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'];

function toDataUrl(mime: string, data: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Settings → Invoicing: issuer details, branding, defaults, numbering. */

/** Fyrway brand Ember — the default invoice accent colour. */
const DEFAULT_ACCENT = '#FF755F';
@Component({
  selector: 'fy-invoicing-settings',
  imports: [ReactiveFormsModule, PaymentMethodsSettingsComponent, WhatsAppSettingsComponent, ExchangeRatesSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack-lg" [formGroup]="form" (ngSubmit)="save()">
      <section class="card stack">
        <h2>Issuer details</h2>
        <p class="muted">Shown on every invoice you issue. Issued invoices keep a snapshot of these details.</p>
        <div class="grid-2">
          <div class="field"><label for="is-bn">Business name</label><input id="is-bn" class="input" formControlName="businessName" /></div>
          <div class="field"><label for="is-cn">Contact name</label><input id="is-cn" class="input" formControlName="contactName" /></div>
          <div class="field"><label for="is-em">Email</label><input id="is-em" class="input" type="email" formControlName="email" /></div>
          <div class="field"><label for="is-ph">Phone</label><input id="is-ph" class="input" type="tel" formControlName="phone" /></div>
          <div class="field"><label for="is-tax">Tax ID</label><input id="is-tax" class="input" formControlName="taxId" /></div>
        </div>
        <div class="field"><label for="is-ad">Address</label><textarea id="is-ad" class="textarea" formControlName="address"></textarea></div>
        <div class="field"><label for="is-pi">Other payment notes (optional)</label><textarea id="is-pi" class="textarea" formControlName="paymentInstructions" placeholder="e.g. Please pay within 14 days."></textarea>
          <span class="hint">Shown on every new invoice under the payment methods.</span></div>
      </section>

      <fy-payment-methods-settings />
      <fy-whatsapp-settings />

      <section class="card stack">
        <h2>Branding</h2>
        <div class="row" style="align-items:flex-start">
          <div class="stack">
            <span class="label">Logo</span>
            @if (logo(); as l) {
              <img [src]="l" alt="Current invoice logo" style="max-height:64px;max-width:200px;object-fit:contain" />
            } @else {
              <img [src]="defaultLogo" alt="Default invoice logo (Fyrway)" style="max-height:48px;max-width:200px;object-fit:contain" />
              <span class="muted small">Using the Fyrway logo. Upload your business logo to replace it on every invoice.</span>
            }
            <div class="row">
              <button type="button" class="btn" (click)="pickLogo()">Upload logo</button>
              @if (logo()) { <button type="button" class="btn ghost" (click)="logo.set(null)">Remove logo</button> }
            </div>
            <span class="hint muted small">PNG, JPEG, SVG or WebP up to 200 KB.</span>
          </div>
          <div class="field">
            <label for="is-ac">Accent color</label>
            <div class="row">
              <input id="is-ac" type="color" class="input" style="width:80px;padding:2px" formControlName="accentColor" />
              <span class="mono small" aria-live="polite">{{ form.controls.accentColor.value.toUpperCase() }}</span>
              <button type="button" class="btn sm" (click)="resetAccent()" [disabled]="form.controls.accentColor.value.toUpperCase() === defaultAccent">Reset to default</button>
            </div>
            <span class="hint muted small">Default is Fyrway Ember ({{ defaultAccent }}). Save to apply.</span>
          </div>
        </div>
      </section>

      <section class="card stack">
        <h2>Defaults and numbering</h2>
        <div class="grid-2">
          <div class="field">
            <label for="is-px">Invoice number prefix</label>
            <input id="is-px" class="input mono" formControlName="invoicePrefix" [attr.aria-invalid]="form.controls.invoicePrefix.invalid" />
            <span class="hint">1–10 letters, digits or dashes. Next number: <span class="mono">{{ nextNumber() }}</span></span>
          </div>
          <div class="field">
            <label for="is-cur">Default currency</label>
            <select id="is-cur" class="select" formControlName="defaultCurrency">
              @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
            </select>
          </div>
          <div class="field">
            <label for="is-tr">Default tax rate (%)</label>
            <input id="is-tr" class="input mono" inputmode="decimal" formControlName="defaultTaxRate" [attr.aria-invalid]="form.controls.defaultTaxRate.invalid" />
            <span class="hint">Fyrway does not assume any tax rules; set what applies to you.</span>
          </div>
          <div class="field"><label for="is-tl">Tax label</label><input id="is-tl" class="input" formControlName="defaultTaxLabel" /></div>
          <div class="field">
            <label for="is-terms">Payment terms (days)</label>
            <input id="is-terms" class="input" type="number" min="0" max="365" formControlName="defaultPaymentTermsDays" />
          </div>
        </div>
        <div class="banner info" role="note">
          @if (mode() === 'local') {
            <span>Local workspace: numbers come from this device's series <span class="mono">{{ first() }}</span>…; enabling sync hands the series to the server.
              Numbers are assigned only when an invoice is issued, so drafts never use a number.</span>
          } @else {
            <span>Synced workspace: the server owns the series and assigns the next number (<span class="mono">{{ first() }}</span>…) when you issue.
              Offline, issuing waits until you reconnect. Numbers already issued on this device are kept.</span>
          }
        </div>
      </section>

      <div class="row">
        <button type="submit" class="btn primary" [disabled]="form.invalid">Save invoicing settings</button>
      </div>
    </form>
    <div style="margin-top: 24px"><fy-exchange-rates /></div>`,
})
export class InvoicingSettingsPage {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly currencies = CURRENCIES;
  protected readonly logo = signal<string | null>(null);
  protected readonly defaultLogo = FYRWAY_INVOICE_LOGO;
  private readonly ws = computed(() => this.store.workspace());
  protected readonly mode = computed(() => this.ws()?.mode ?? 'local');
  private readonly prefix = signal('FYR');
  protected readonly first = computed(() => formatInvoiceNumber(this.prefix() || 'FYR', 1));
  protected readonly nextNumber = computed(() => formatInvoiceNumber(this.prefix() || 'FYR', (this.ws()?.localInvoiceSeq ?? 0) + 1));
  private loadedFor = '';

  protected readonly form = this.fb.group({
    businessName: [''],
    contactName: [''],
    email: ['', Validators.email],
    phone: [''],
    address: [''],
    taxId: [''],
    paymentInstructions: [''],
    accentColor: [DEFAULT_ACCENT],
    invoicePrefix: ['FYR', [Validators.required, Validators.pattern(/^[A-Za-z0-9-]{1,10}$/)]],
    defaultCurrency: ['USD' as CurrencyCode],
    defaultTaxRate: ['0', [(c: { value: string }) => (c.value === '' || (isValidDecimal(c.value) && Number(c.value) >= 0) ? null : { decimal: true })]],
    defaultTaxLabel: ['Tax'],
    defaultPaymentTermsDays: [14, [Validators.min(0), Validators.max(365)]],
  });

  constructor() {
    this.form.controls.invoicePrefix.valueChanges.subscribe((v) => this.prefix.set(v.toUpperCase()));
    effect(() => {
      const ws = this.ws();
      if (!ws || this.loadedFor === ws.id) return;
      this.loadedFor = ws.id;
      const i = ws.issuer;
      this.form.reset({
        businessName: i.businessName,
        contactName: i.contactName ?? '',
        email: i.email ?? '',
        phone: i.phone ?? '',
        address: i.address ?? '',
        taxId: i.taxId ?? '',
        paymentInstructions: i.paymentInstructions ?? '',
        accentColor: i.accentColor ?? DEFAULT_ACCENT,
        invoicePrefix: i.invoicePrefix,
        defaultCurrency: i.defaultCurrency,
        defaultTaxRate: i.defaultTaxRate ?? '0',
        defaultTaxLabel: i.defaultTaxLabel ?? 'Tax',
        defaultPaymentTermsDays: i.defaultPaymentTermsDays,
      });
      this.prefix.set(i.invoicePrefix);
      this.logo.set(i.logoDataUrl ?? null);
    });
  }

  protected async pickLogo() {
    const f = await this.platform.files.pick(LOGO_TYPES);
    if (!f) return;
    if (!LOGO_TYPES.includes(f.mime)) {
      this.toast.error('Choose a PNG, JPEG, SVG or WebP image.');
      return;
    }
    if (f.data.length > MAX_LOGO_BYTES) {
      this.toast.error(`The logo is ${Math.ceil(f.data.length / 1024)} KB; the limit is 200 KB.`);
      return;
    }
    this.logo.set(toDataUrl(f.mime, f.data));
  }

  protected readonly defaultAccent = DEFAULT_ACCENT;

  /** Back to the brand default (Ember). Marks the form dirty so Save applies it. */
  protected resetAccent() {
    this.form.controls.accentColor.setValue(DEFAULT_ACCENT);
    this.form.controls.accentColor.markAsDirty();
  }

  protected save() {
    const ws = this.ws();
    if (!ws || this.form.invalid) return;
    const v = this.form.getRawValue();
    const issuer: IssuerDetails = {
      ...ws.issuer,
      businessName: v.businessName.trim(),
      contactName: v.contactName.trim(),
      email: v.email.trim(),
      phone: v.phone.trim(),
      address: v.address.trim(),
      taxId: v.taxId.trim(),
      paymentInstructions: v.paymentInstructions.trim(),
      accentColor: v.accentColor,
      invoicePrefix: v.invoicePrefix.trim().toUpperCase(),
      defaultCurrency: v.defaultCurrency,
      defaultTaxRate: v.defaultTaxRate || '0',
      defaultTaxLabel: v.defaultTaxLabel.trim() || 'Tax',
      defaultPaymentTermsDays: Number(v.defaultPaymentTermsDays),
      logoDataUrl: this.logo() ?? undefined,
    };
    this.store.update('workspace', ws.id, { issuer });
    this.form.markAsPristine();
    this.toast.success('Invoicing settings saved.');
  }
}
