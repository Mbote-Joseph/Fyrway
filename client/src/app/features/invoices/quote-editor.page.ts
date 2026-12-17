import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { FYRWAY_INVOICE_LOGO } from '../../core/domain/brand-logo';
import { invoiceHtml, invoicePdf, type InvoiceDocInput } from '../../core/domain/export';
import { isValidDecimal, lineAmount } from '../../core/domain/money';
import { renderMessage, whatsappSettings } from '../../core/domain/messages';
import { QUOTE_STATUS, depositGross, quoteDisplayStatus, quoteTotals } from '../../core/domain/quote';
import { formatPhone } from '../../core/domain/phone';
import { CURRENCIES, type CurrencyCode, type Quote, type QuoteLine, type QuoteStatus } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { ActivityFeedComponent } from '../../shared/ui/activity-feed.component';
import { clientComboOptions } from '../../shared/ui/client-options';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { invoiceLabel, money, statusChipClass } from './billing-util';
import { AiDraftService } from '../../core/services/ai-draft.service';
import { QuoteActionsService } from './quote-actions.service';
import { WhatsAppDialogComponent, type WhatsAppRecipient } from './whatsapp-dialog.component';

/** One quote: items, terms, deposit, then send → accept → deposit invoice → final invoice. */
@Component({
  selector: 'fy-quote-editor',
  imports: [FormsModule, RouterLink, ActivityFeedComponent, ComboboxComponent, EmptyStateComponent, IconComponent, WhatsAppDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './quote-editor.page.html',
  styles: [`
    .lines td { vertical-align: top; }
    @media (min-width: 721px) { .lines .input { min-width: 70px; } .lines .desc { min-width: 200px; } }
    .lines .qty { width: 80px; }
    .add-item { display: grid; grid-template-columns: minmax(180px, 2fr) minmax(70px, 0.6fr) minmax(100px, 1fr) minmax(80px, 0.8fr) auto auto; gap: 12px; align-items: end;
      margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--fyr-border); }
    .add-item .amount { padding-bottom: 10px; white-space: nowrap; }
    .totals { margin-left: auto; min-width: min(260px, 100%); }
    .totals div { display: flex; justify-content: space-between; gap: 16px; padding: 4px 0; }
    .totals .grand { font-weight: 700; border-top: 2px solid var(--fyr-border); padding-top: 8px; }
    .totals .dep { color: var(--fyr-active); font-weight: 700; }
    .flow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .btn.wa { color: var(--fyr-complete); }
    iframe.preview { width: 100%; height: 900px; border: 1px solid var(--fyr-border); border-radius: 12px; background: #fff; }
    @media (max-width: 720px) { .add-item { grid-template-columns: 1fr 1fr; } .add-item .title-field { grid-column: 1 / -1; } iframe.preview { height: 640px; } }
  `],
})
export class QuoteEditorPage {
  private readonly store = inject(StoreService);
  protected readonly actions = inject(QuoteActionsService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly waDialog = viewChild.required(WhatsAppDialogComponent);

  readonly id = input.required<string>();

  protected readonly currencies = CURRENCIES;
  protected readonly statusUi = QUOTE_STATUS;
  protected readonly today = localToday();
  protected readonly showPreview = signal(false);
  protected readonly itemTitle = signal('');
  protected readonly itemQty = signal('1');
  protected readonly itemPrice = signal('');
  protected readonly itemDiscount = signal('');

  protected readonly quote = computed(() => {
    const q = this.store.get('quote', this.id());
    return q && !q.deletedAt ? q : undefined;
  });
  protected readonly editable = computed(() => {
    const q = this.quote();
    return !!q && this.actions.editable(q);
  });
  protected readonly display = computed(() => {
    const q = this.quote();
    return q ? quoteDisplayStatus(q, this.today) : 'draft';
  });
  protected readonly client = computed(() => this.store.get('client', this.quote()?.clientId));
  protected readonly project = computed(() => this.store.get('project', this.quote()?.projectId));
  protected readonly clientOpts = computed(() =>
    clientComboOptions(this.store.list('client')(), { currentId: this.quote()?.clientId, includeSelf: false }),
  );
  protected readonly projects = computed(() => [...this.store.list('project')()].filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly contacts = computed(() => (this.client()?.members ?? []).map((m) => ({ ...m, label: `${m.name}${m.role ? ' (' + m.role + ')' : ''}${m.phone ? ' · ' + formatPhone(m.phone) : ''}` })));
  protected readonly totals = computed(() => {
    const q = this.quote();
    return q ? quoteTotals(q) : null;
  });
  protected readonly deposit = computed(() => {
    const q = this.quote();
    return q && Number(q.depositPercent) > 0 ? depositGross(q) : null;
  });
  protected readonly depositInvoice = computed(() => this.store.get('invoice', this.quote()?.depositInvoiceId ?? undefined));
  protected readonly finalInvoice = computed(() => this.store.get('invoice', this.quote()?.invoiceId ?? undefined));
  protected readonly itemValid = computed(
    () => !!this.itemTitle().trim() && isValidDecimal(this.itemPrice().trim()) && /^\d+(\.\d+)?$/.test(this.itemQty().trim()) && (!this.itemDiscount().trim() || isValidDecimal(this.itemDiscount().trim())),
  );
  protected readonly itemAmount = computed(() => this.amount({ quantity: this.itemQty() || '1', unitRate: this.itemPrice() || '0', discountPercent: this.itemDiscount() || '0' }));
  protected readonly waEnabled = computed(() => {
    this.store.workspace();
    return whatsappSettings(this.store.workspace()?.issuer).enabled;
  });

  private readonly docInput = computed<InvoiceDocInput | null>(() => {
    const q = this.quote();
    const t = this.totals();
    const ws = this.store.workspace();
    if (!q || !t || !ws) return null;
    const c = this.client();
    return {
      invoice: {
        number: q.number, currency: q.currency, issueDate: q.issueDate, dueDate: q.validUntil ?? null, discountPercent: q.discountPercent || '0',
        taxRate: q.taxRate || '0', taxLabel: q.taxLabel, notes: [q.terms.trim(), q.notes.trim()].filter(Boolean).join('\n\n'), paymentInstructions: '',
        paymentMethods: q.paymentMethods ?? [], attention: q.attention ?? null,
      },
      lines: q.lines.map((l, i) => ({ description: l.description, quantity: this.num(l.quantity, '1'), unitRate: this.num(l.unitRate), discountPercent: this.num(l.discountPercent), order: i })),
      totals: t,
      issuer: { ...ws.issuer, logoDataUrl: ws.issuer.logoDataUrl || FYRWAY_INVOICE_LOGO },
      client: { name: c?.name ?? 'Unknown client', email: c?.email, phone: c?.phone, address: c?.address, taxId: c?.taxId },
      project: this.project() ? { name: this.project()!.name } : null,
      statusLabel: QUOTE_STATUS[this.display()].label,
      kind: { title: 'Quote', dueLabel: 'Valid until', noBalance: true, deposit: this.deposit() ? { percent: q.depositPercent, amount: this.deposit()! } : null },
    };
  });
  protected readonly previewSrc = computed(() => {
    const d = this.docInput();
    return this.sanitizer.bypassSecurityTrustHtml(d ? invoiceHtml(d) : '');
  });

  protected m = money;
  protected date = formatDate;
  protected label = invoiceLabel;
  protected chip = statusChipClass;
  private num(s: string, fallback = '0') {
    return isValidDecimal((s ?? '').trim().replace(/^-/, '')) ? s.trim() : fallback;
  }
  protected amount(l: Pick<QuoteLine, 'quantity' | 'unitRate' | 'discountPercent'>): string {
    try {
      return lineAmount(l);
    } catch {
      return '0.00';
    }
  }
  protected valid(s: string) {
    return isValidDecimal((s ?? '').trim());
  }

  private run(fn: () => void) {
    try {
      fn();
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
  protected patch(p: Partial<Quote>) {
    const q = this.quote();
    if (q) this.run(() => this.actions.update(q, p));
  }
  protected setClient(id: string) {
    const c = id ? this.store.get('client', id) : null;
    if (c) this.patch({ clientId: id, currency: c.defaultCurrency, attention: null });
  }
  protected setAttention(id: string) {
    const m = this.contacts().find((x) => x.id === id);
    this.patch({ attention: m ? { name: m.name, ...(m.role ? { role: m.role } : {}), ...(m.phone ? { phone: m.phone } : {}), ...(m.email ? { email: m.email } : {}) } : null });
  }
  protected patchLine(l: QuoteLine, p: Partial<QuoteLine>) {
    const q = this.quote();
    if (q) this.run(() => this.actions.updateLine(q, l.id, p));
  }
  protected removeLine(l: QuoteLine) {
    const q = this.quote();
    if (q) this.run(() => this.actions.removeLine(q, l.id));
  }
  protected move(l: QuoteLine, dir: -1 | 1) {
    const q = this.quote();
    if (q) this.run(() => this.actions.moveLine(q, l.id, dir));
  }
  protected readonly ai = inject(AiDraftService);
  protected readonly aiMessage = signal('');
  protected readonly aiBusy = signal(false);
  protected readonly aiNotes = signal('');
  protected async draftItems() {
    const q = this.quote();
    if (!q || this.aiBusy()) return;
    const client = this.store.get('client', q.clientId);
    const project = q.projectId ? this.store.get('project', q.projectId) : null;
    const rate = client?.hourlyRate || project?.hourlyRate || '';
    const context = [`Currency: ${q.currency}`, rate ? `Hourly rate: ${rate} ${q.currency}` : 'Hourly rate: unknown', '', 'Client message:', this.aiMessage().trim()].join('\n');
    this.aiBusy.set(true);
    try {
      const d = await this.ai.draft('quote_lines', context);
      const cur = this.quote() ?? q;
      if (!d.lines.length) this.toast.show('No items found in that message.');
      this.run(() => {
        let latest = cur;
        for (const l of d.lines) {
          this.actions.addLine(latest, { description: l.description, quantity: l.quantity, unitRate: l.unitRate, discountPercent: '0' });
          latest = this.quote() ?? latest;
        }
      });
      this.aiNotes.set(d.notes);
      if (d.lines.length) this.toast.success(`Added ${d.lines.length} draft ${d.lines.length === 1 ? 'item' : 'items'}. Check the prices.`);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.aiBusy.set(false);
    }
  }

  protected addItem() {
    const q = this.quote();
    if (!q || !this.itemValid()) return;
    this.run(() => {
      this.actions.addLine(q, { description: this.itemTitle(), quantity: this.itemQty() || '1', unitRate: this.itemPrice(), discountPercent: this.itemDiscount().trim() || '0' });
      this.itemTitle.set('');
      this.itemQty.set('1');
      this.itemPrice.set('');
      this.itemDiscount.set('');
    });
  }

  protected setStatus(s: QuoteStatus) {
    const q = this.quote();
    if (!q) return;
    this.run(() => {
      this.actions.setStatus(q, s);
      const msg: Partial<Record<QuoteStatus, string>> = { sent: 'Marked as sent.', accepted: 'Quote accepted.', declined: 'Marked as declined.', draft: 'Reopened for changes.' };
      this.toast.success(msg[s] ?? 'Saved.');
    });
  }
  protected requestDeposit() {
    const q = this.quote();
    if (!q) return;
    this.run(() => {
      const inv = this.actions.requestDeposit(q);
      this.toast.success('Deposit invoice created. Check it, then issue it.');
      void this.router.navigate(['/invoices', inv.id]);
    });
  }
  protected async convert() {
    const q = this.quote();
    if (!q) return;
    const dep = this.depositInvoice();
    if (dep && dep.status === 'draft') {
      const ok = await this.confirm.confirm('The deposit invoice is still a draft', 'Its amount will still be taken off the final invoice. Issue the deposit invoice first if the client should pay it separately.', { confirmLabel: 'Create final invoice' });
      if (!ok) return;
    }
    this.run(() => {
      const inv = this.actions.convert(q);
      this.toast.success(`Invoice created from quote ${q.number}.`);
      void this.router.navigate(['/invoices', inv.id]);
    });
  }
  protected duplicate() {
    const q = this.quote();
    if (!q) return;
    const copy = this.actions.duplicate(q);
    this.toast.success(`Copied to ${copy.number}.`);
    void this.router.navigate(['/invoices/quotes', copy.id]);
  }
  protected async remove() {
    const q = this.quote();
    if (!q) return;
    const ok = await this.confirm.confirm(`Delete quote ${q.number}?`, 'It moves to Trash.', { danger: true, confirmLabel: 'Delete quote' });
    if (!ok) return;
    this.run(() => {
      this.actions.remove(q);
      this.toast.success('Quote moved to Trash.', { label: 'Undo', run: () => this.store.restore('quote', q.id) });
      void this.router.navigate(['/invoices/quotes']);
    });
  }

  private fileName() {
    return `Quote-${this.quote()?.number ?? 'draft'}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
  }
  protected async downloadPdf() {
    const d = this.docInput();
    if (d) await this.platform.files.save(this.fileName(), 'application/pdf', invoicePdf(d));
  }
  protected async print() {
    const d = this.docInput();
    if (d) await this.platform.files.print(invoiceHtml(d), this.fileName().replace(/\.pdf$/, ''));
  }
  protected whatsapp() {
    const q = this.quote();
    const t = this.totals();
    const d = this.docInput();
    if (!q || !t || !d) return;
    const c = this.client();
    const issuer = this.store.workspace()?.issuer;
    const recipients = [
      ...(q.attention?.phone ? [{ name: q.attention.name, phone: q.attention.phone, role: 'Contact on quote' }] : []),
      ...(c?.phone ? [{ name: c.name, phone: c.phone, role: 'Client' }] : []),
      ...(c?.members ?? []).filter((m) => m.phone).map((m) => ({ name: m.name, phone: m.phone, role: m.role || 'Member' })),
    ];
    const message = (to: WhatsAppRecipient | null) => renderMessage(whatsappSettings(issuer).quoteTemplate, {
      clientName: c?.name ?? 'there', contactName: to?.name ?? q.attention?.name, recipientPhone: to?.phone ?? c?.phone, number: q.number, currency: q.currency, total: t.total, balance: t.total,
      dueDate: q.validUntil, today: this.today, business: issuer?.businessName || issuer?.contactName || '', paymentMethods: q.paymentMethods ?? [], deposit: this.deposit(),
    });
    this.waDialog().show({
      title: `Send quote ${q.number}`,
      what: `Quote ${q.number}`,
      recipients,
      clientName: c?.kind === 'group' ? c.name : undefined,
      message,
      pdf: () => ({ name: this.fileName(), bytes: invoicePdf(d) }),
      log: { entity: 'quote', id: q.id },
    });
    if (q.status === 'draft' && q.lines.length) this.run(() => this.actions.setStatus(q, 'sent'));
  }
  protected setCurrency(c: CurrencyCode) {
    this.patch({ currency: c });
  }
}
