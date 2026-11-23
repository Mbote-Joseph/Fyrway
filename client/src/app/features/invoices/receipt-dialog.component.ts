import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { StoreService } from '../../core/data/store.service';
import { receiptHtml, receiptPdf, type ReceiptDocInput } from '../../core/domain/export';
import { FYRWAY_INVOICE_LOGO } from '../../core/domain/brand-logo';
import { buildReceipt, receiptDefaults } from '../../core/domain/receipt';
import type { Invoice, Payment, ReceiptOverride } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { IconComponent } from '../../shared/ui/icon.component';
import { InvoiceMessagesService } from './invoice-messages.service';
import type { WhatsAppRequest } from './whatsapp-dialog.component';

/**
 * Receipt for one payment. "Received from" and the project line can be changed
 * (saved on the invoice so the receipt reads the same next time, on every device).
 */
@Component({
  selector: 'fy-receipt-dialog',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog wide" aria-labelledby="rc-title" (close)="open.set(null)">
    @if (doc(); as r) {
      <div class="dialog-body stack">
        <h2 id="rc-title" style="margin:0">Receipt {{ r.number }}</h2>
        <div class="grid-2">
          <div class="field"><label for="rc-from">Received from</label>
            <input id="rc-from" class="input" [value]="r.receivedFrom" (change)="edit({ receivedFrom: $any($event.target).value })" maxlength="200" />
            <span class="hint">The name the receipt is made out to.</span></div>
          <div class="field"><label for="rc-project">Project shown</label>
            <input id="rc-project" class="input" list="rc-projects" [value]="r.project ?? ''" (change)="edit({ project: $any($event.target).value.trim() })" maxlength="200" placeholder="Not shown" />
            <datalist id="rc-projects">@for (p of projectNames(); track p) { <option [value]="p"></option> }</datalist>
            <span class="hint">Pick or type a project. Leave empty to hide it.</span></div>
        </div>
        <div class="field"><label for="rc-note">Note on the receipt (optional)</label>
          <input id="rc-note" class="input" [value]="r.note ?? ''" (change)="edit({ note: $any($event.target).value })" maxlength="1000" placeholder="e.g. Deposit for phase 1" /></div>
        <iframe class="preview" title="Receipt preview" sandbox="" [srcdoc]="previewSrc()"></iframe>
      </div>
      <div class="dialog-actions wrap">
        <button type="button" class="btn" (click)="close()">Close</button>
        <button type="button" class="btn" (click)="download()"><fy-icon name="download" [size]="16" /> PDF</button>
        <button type="button" class="btn" (click)="print()"><fy-icon name="print" [size]="16" /> Print</button>
        @if (canShare) { <button type="button" class="btn" (click)="share()"><fy-icon name="share" [size]="16" /> Share</button> }
        @if (waEnabled()) { <button type="button" class="btn primary" (click)="whatsapp()"><fy-icon name="whatsapp" [size]="16" /> Send on WhatsApp</button> }
      </div>
    }
  </dialog>
  `,
  styles: [`
    .preview { width: 100%; height: 520px; border: 1px solid var(--fyr-border); border-radius: 12px; background: #fff; }
    .wrap { flex-wrap: wrap; }
    @media (max-width: 720px) { .preview { height: 420px; } }
  `],
})
export class ReceiptDialogComponent {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly messages = inject(InvoiceMessagesService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  /** Emitted with a ready WhatsApp request (the host shows its WhatsApp dialog). */
  readonly sendWhatsApp = output<WhatsAppRequest>();

  protected readonly open = signal<{ invoiceId: string; paymentId: string } | null>(null);
  protected readonly canShare = !!this.platform.files.share;
  protected readonly waEnabled = computed(() => {
    this.store.workspace();
    return this.messages.enabled();
  });
  protected readonly projectNames = computed(() => [...new Set(this.store.list('project')().map((p) => p.name))].sort());

  private readonly invoice = computed(() => {
    const o = this.open();
    return o ? this.store.get('invoice', o.invoiceId) : undefined;
  });
  protected readonly doc = computed<ReceiptDocInput | null>(() => {
    const o = this.open();
    const inv = this.invoice();
    if (!o || !inv) return null;
    const payments = this.store.list('payment')().filter((p) => p.invoiceId === inv.id);
    const payment = payments.find((p) => p.id === o.paymentId);
    if (!payment) return null;
    const ws = this.store.workspace()!;
    const issuer = inv.issuerSnapshot ?? ws.issuer;
    const projectName = inv.projectId ? this.store.get('project', inv.projectId)?.name : null;
    return buildReceipt({
      invoice: inv,
      issuer: { ...issuer, logoDataUrl: issuer.logoDataUrl || FYRWAY_INVOICE_LOGO },
      payment,
      payments,
      invoiceTotal: this.messages.totals(inv).total,
      defaults: receiptDefaults(inv, this.store.get('client', inv.clientId)?.name, projectName),
      override: inv.receipts?.[payment.id] ?? null,
    });
  });
  protected readonly previewSrc = computed(() => {
    const d = this.doc();
    return this.sanitizer.bypassSecurityTrustHtml(d ? receiptHtml(d) : '');
  });

  show(inv: Invoice, payment: Payment) {
    this.open.set({ invoiceId: inv.id, paymentId: payment.id });
    this.dlg().nativeElement.showModal();
  }

  protected close() {
    this.dlg().nativeElement.close();
    this.open.set(null);
  }

  protected edit(patch: ReceiptOverride) {
    const inv = this.invoice();
    const o = this.open();
    if (!inv || !o) return;
    const cur = inv.receipts?.[o.paymentId] ?? {};
    this.store.update('invoice', inv.id, { receipts: { ...(inv.receipts ?? {}), [o.paymentId]: { ...cur, ...patch } } });
  }

  private file(): { name: string; bytes: Uint8Array } | null {
    const d = this.doc();
    return d ? { name: `Receipt-${d.number}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_'), bytes: receiptPdf(d) } : null;
  }
  protected async download() {
    const f = this.file();
    if (f) await this.platform.files.save(f.name, 'application/pdf', f.bytes);
  }
  protected async print() {
    const d = this.doc();
    if (d) await this.platform.files.print(receiptHtml(d), `Receipt-${d.number}`);
  }
  protected async share() {
    const f = this.file();
    if (f && this.platform.files.share) await this.platform.files.share(f.name, 'application/pdf', f.bytes);
  }
  protected whatsapp() {
    const inv = this.invoice();
    const d = this.doc();
    if (!inv || !d) return;
    const req: WhatsAppRequest = {
      title: `Send receipt ${d.number}`,
      what: `Receipt ${d.number}`,
      recipients: this.messages.recipients(inv),
      clientName: this.messages.clientName(inv),
      message: (to) => this.messages.message(inv, 'receipt', { paidAmount: d.amount, paidDate: d.paidDate }, to),
      pdf: () => this.file()!,
      log: { entity: 'invoice', id: inv.id },
    };
    this.close();
    this.sendWhatsApp.emit(req);
  }
}
