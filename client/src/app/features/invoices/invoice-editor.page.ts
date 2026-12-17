import { ReminderEditorComponent } from '../reminders/reminder-editor.component';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId } from '../../core/data/ids';
import { PLATFORM } from '../../core/platform/platform';
import { INVOICE_STATUS_LABEL, canBillProject, canPerform, effectiveStatus } from '../../core/domain/invoice';
import { isValidDecimal, lineAmount } from '../../core/domain/money';
import { taskLineRate } from '../../core/domain/task-billing';
import { CURRENCIES, type CurrencyCode, type Invoice, type InvoiceLine, type InvoiceRepeat, type InvoiceStatus, type RepeatEvery } from '../../core/model/types';
import { REPEAT_LABEL, nextRepeatDate } from '../../core/domain/recurring-invoice';
import { unbilledExpenses } from '../../core/domain/expense';
import { PROJECT_TYPE_LABELS } from '../../core/data/defaults';
import { ActivityFeedComponent } from '../../shared/ui/activity-feed.component';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { invoiceLabel, money, safeTotals, statusChipClass } from './billing-util';
import { BillingActionError, InvoiceActionsService } from './invoice-actions.service';
import { renderInvoiceHtml, renderInvoicePdf, type InvoiceDoc } from './invoice-render';
import { MarkPaidDialogComponent } from './mark-paid-dialog.component';
import { WhatsAppDialogComponent } from './whatsapp-dialog.component';
import { ReceiptDialogComponent } from './receipt-dialog.component';
import { InvoiceMessagesService } from './invoice-messages.service';
import { formatPhone } from '../../core/domain/phone';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

@Component({
  selector: 'fy-invoice-editor',
  imports: [FormsModule, RouterLink, ActivityFeedComponent, EmptyStateComponent, IconComponent, ReminderEditorComponent, MarkPaidDialogComponent, ComboboxComponent, WhatsAppDialogComponent, ReceiptDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './invoice-editor.page.html',
  styles: `
    .methods { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
    .method { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--fyr-border); border-radius: 10px; cursor: pointer; }
    .method.on { border-color: var(--fyr-active); background: var(--fyr-active-bg); }
    .method input { margin-top: 3px; width: 18px; height: 18px; flex: none; }
    .method .details { display: block; white-space: pre-line; color: var(--fyr-text-muted); font-size: 0.875rem; overflow-wrap: anywhere; }
    .btn.wa { color: var(--fyr-complete); }
    .lines td { vertical-align: top; }
    @media (min-width: 721px) { .lines .input { min-width: 70px; } .lines .desc { min-width: 200px; } }
    .lines .qty { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .lines .qty .input { min-width: 0; width: 90px; }
    .add-item { display: grid; grid-template-columns: minmax(180px, 2fr) minmax(100px, 1fr) minmax(90px, 1fr) auto auto; gap: 12px; align-items: end; margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--fyr-border); }
    .add-item .amount { padding-bottom: 10px; white-space: nowrap; }
    .more-sources { margin-top: 12px; }
    .more-sources summary { cursor: pointer; }
    @media (max-width: 720px) { .add-item { grid-template-columns: 1fr 1fr; } .add-item .title-field { grid-column: 1 / -1; } }
    .totals { margin-left: auto; min-width: min(280px, 100%); }
    .totals div { display: flex; justify-content: space-between; gap: 16px; padding: 4px 0; }
    .totals .grand { font-weight: 700; border-top: 2px solid var(--fyr-border); padding-top: 8px; }
    iframe.preview { width: 100%; height: 900px; border: 1px solid var(--fyr-border); border-radius: 12px; background: #fff; }
    @media (max-width: 720px) { iframe.preview { height: 640px; } }
  `,
})
export class InvoiceEditorPage {
  private readonly store = inject(StoreService);
  protected readonly actions = inject(InvoiceActionsService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);

  readonly id = input.required<string>();

  protected readonly currencies = CURRENCIES;
  protected readonly statusLabel = INVOICE_STATUS_LABEL;
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly showPreview = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canShare = !!this.platform.files.share;

  // Payment form state; the key is generated once per payment attempt and reused on retry.
  protected payAmount = '';
  protected payDate = localToday();
  protected payRef = '';
  private paymentKey = newId();

  protected readonly invoice = computed(() => {
    const inv = this.store.get('invoice', this.id());
    return inv && !inv.deletedAt ? inv : undefined;
  });
  protected readonly draft = computed(() => this.invoice()?.status === 'draft');
  protected readonly editable = computed(() => this.draft() && !this.invoice()?.issuePending);
  protected readonly liveLines = computed(() => {
    const id = this.id();
    return this.store
      .list('invoice_line')()
      .filter((l) => l.invoiceId === id)
      .sort((a, b) => a.order - b.order);
  });
  /** Issued invoices show the locked snapshot. */
  protected readonly lines = computed<InvoiceLine[]>(() => {
    const inv = this.invoice();
    if (inv && inv.status !== 'draft' && inv.linesSnapshot) return inv.linesSnapshot;
    return this.liveLines();
  });
  protected readonly payments = computed(() => {
    const id = this.id();
    return this.store
      .list('payment')()
      .filter((p) => p.invoiceId === id && !p.deletedAt)
      .sort((a, b) => a.date.localeCompare(b.date));
  });
  protected readonly totals = computed(() => {
    const inv = this.invoice();
    return inv ? safeTotals(inv, this.liveLines(), this.payments()) : null;
  });
  protected readonly status = computed<InvoiceStatus>(() => {
    const inv = this.invoice();
    const t = this.totals();
    if (!inv || !t) return 'draft';
    return effectiveStatus(inv, t, localToday());
  });

  /** Invoice recipients: never the self ("Me (personal)") client. */
  protected readonly clients = computed(() =>
    [...this.store.list('client')()]
      .filter((c) => c.kind !== 'self' && (!c.archivedAt || c.id === this.invoice()?.clientId))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients(), { currentId: this.invoice()?.clientId }));
  protected readonly client = computed(() => {
    const inv = this.invoice();
    return inv ? this.store.get('client', inv.clientId) : undefined;
  });
  /** Invoice follow-up reminders: non-personal, issued and unpaid only. */
  protected readonly followUpAllowed = computed(() => {
    const st = this.status();
    return (st === 'issued' || st === 'partially_paid' || st === 'overdue') && this.project()?.type !== 'personal';
  });
  protected readonly project = computed(() => {
    const inv = this.invoice();
    return inv?.projectId ? this.store.get('project', inv.projectId) : undefined;
  });
  protected readonly projects = computed(() => {
    const cur = this.project();
    const list = this.actions.billableProjects().filter((p) => !p.archivedAt);
    return cur && !list.some((p) => p.id === cur.id) ? [cur, ...list] : list;
  });
  protected readonly projectWarning = computed(() => {
    const p = this.project();
    const inv = this.invoice();
    if (!p || !inv) return null;
    if (inv.status === 'draft') {
      const v = canBillProject(p);
      return v.ok ? null : v.reason;
    }
    const notes: string[] = [];
    if (p.archivedAt || p.deletedAt) notes.push('The project is archived or deleted; this invoice stays visible for audit.');
    if (inv.projectTypeAtIssue && inv.projectTypeAtIssue !== p.type)
      notes.push(`Project type was ${PROJECT_TYPE_LABELS[inv.projectTypeAtIssue]} when issued; it is now ${PROJECT_TYPE_LABELS[p.type]}.`);
    return notes.join(' ') || null;
  });

  /** Issuer details are needed for a complete invoice (the server also requires a business name to issue). */
  protected readonly missingIssuer = computed(() => !this.store.workspace()?.issuer.businessName?.trim());
  protected readonly issueVerdict = computed(() => {
    const inv = this.invoice();
    const t = this.totals();
    if (!inv || !t) return { ok: false };
    return canPerform(inv, t, 'issue', { project: this.project() ?? null, lineCount: this.liveLines().length, client: this.client() ?? null });
  });
  /** People the invoice can be addressed to: the client's members/contacts. */
  protected readonly contacts = computed(() =>
    (this.client()?.members ?? []).map((m) => ({
      key: m.id,
      label: `${m.name}${m.role ? ' (' + m.role + ')' : ''}${m.phone ? ' · ' + formatPhone(m.phone) : ''}`,
      contact: m,
    })),
  );
  protected readonly attentionKey = computed(() => {
    const a = this.invoice()?.attention;
    if (!a) return '';
    return this.contacts().find((c) => c.contact.name === a.name && (c.contact.phone ?? '') === (a.phone ?? ''))?.key ?? '';
  });
  /** Saved methods plus any selected copies whose saved method was deleted. */
  protected readonly methodChoices = computed(() => {
    const saved = this.store.workspace()?.issuer.paymentMethods ?? [];
    const onInv = this.invoice()?.paymentMethods ?? [];
    return [
      ...saved.map((m) => ({ id: m.id, label: m.label, details: onInv.find((x) => x.id === m.id)?.details ?? m.details, orphan: false })),
      ...onInv.filter((m) => !saved.some((s) => s.id === m.id)).map((m) => ({ ...m, orphan: true })),
    ];
  });
  protected readonly selectedMethodIds = computed(() => new Set((this.invoice()?.paymentMethods ?? []).map((m) => m.id)));
  private readonly messages = inject(InvoiceMessagesService);
  protected readonly waDialog = viewChild.required(WhatsAppDialogComponent);
  private readonly receiptDialog = viewChild.required(ReceiptDialogComponent);
  /** After "Mark as paid": open the receipt for that payment, ready to send. */
  protected afterPaid(inv: Invoice) {
    const latest = [...this.payments()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (latest) this.receiptDialog().show(inv, latest);
  }
  protected readonly waEnabled = computed(() => {
    this.store.workspace();
    return this.messages.enabled();
  });
  protected whatsapp(inv: Invoice, kind: 'invoice' | 'reminder') {
    if (this.fullyPaid()) return; // a paid invoice is not sent again: send its receipt
    this.waDialog().show(this.messages.request(inv, kind));
  }
  /** Paid in full: the invoice is no longer sent or shared, only its receipts. */
  protected readonly fullyPaid = computed(() => this.status() === 'paid');
  /** The most recent payment (for "Send receipt" at the top of the page). */
  protected readonly lastPayment = computed(() => [...this.payments()].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))[0] ?? null);
  protected openLastReceipt(inv: Invoice) {
    const p = this.lastPayment();
    if (p) this.receiptDialog().show(inv, p);
  }
  protected readonly payVerdict = computed(() => {
    const inv = this.invoice();
    const t = this.totals();
    return inv && t ? canPerform(inv, t, 'record_payment') : { ok: false };
  });
  protected readonly voidVerdict = computed(() => {
    const inv = this.invoice();
    const t = this.totals();
    return inv && t ? canPerform(inv, t, 'void') : { ok: false };
  });

  private readonly doc = computed<InvoiceDoc | null>(() => {
    const inv = this.invoice();
    const t = this.totals();
    const ws = this.store.workspace();
    if (!inv || !t || !ws) return null;
    const c = this.client();
    return {
      invoice: inv,
      lines: this.lines(),
      issuer: inv.issuerSnapshot ?? ws.issuer,
      client: inv.clientSnapshot ?? { name: c?.name ?? 'Unknown client', email: c?.email, phone: c?.phone, address: c?.address, taxId: c?.taxId },
      totals: t,
      status: this.status(),
      projectName: this.project()?.name ?? null,
    };
  });
  protected readonly previewHtml = computed(() => {
    const d = this.doc();
    return d ? renderInvoiceHtml(d) : '';
  });

  /** Our own escaped markup, shown in a fully sandboxed iframe (no scripts, no same-origin). */
  protected readonly previewSrc = computed(() => this.sanitizer.bypassSecurityTrustHtml(this.previewHtml()));

  protected m = money;
  protected chip = statusChipClass;
  protected label = invoiceLabel;
  protected date = formatDate;

  protected amount(l: InvoiceLine): string {
    try {
      return lineAmount(l);
    } catch {
      return '0.00';
    }
  }
  protected validDecimal(s: string): boolean {
    return isValidDecimal(s.trim());
  }

  private run(fn: () => void) {
    this.error.set(null);
    try {
      fn();
    } catch (e) {
      if (e instanceof BillingActionError || e instanceof Error) {
        this.error.set(e.message);
        this.toast.error(e.message);
      } else throw e;
    }
  }

  protected patch(patch: Partial<Invoice>) {
    const inv = this.invoice();
    if (inv) this.run(() => this.actions.updateInvoice(inv, patch));
  }
  protected setAttention(key: string) {
    if (key === '__current') return;
    const c = this.contacts().find((x) => x.key === key)?.contact;
    this.patch({ attention: c ? { name: c.name, ...(c.role ? { role: c.role } : {}), ...(c.phone ? { phone: c.phone } : {}), ...(c.email ? { email: c.email } : {}) } : null });
  }
  protected toggleMethod(id: string) {
    const inv = this.invoice();
    if (!inv) return;
    const ids = new Set(this.selectedMethodIds());
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    this.run(() => this.actions.setPaymentMethods(inv, [...ids]));
  }
  protected setCurrency(c: CurrencyCode) {
    this.patch({ currency: c });
  }
  protected setClient(id: string) {
    if (id) this.patch({ clientId: id });
  }
  protected setProject(id: string) {
    const p = id ? this.store.get('project', id) : null;
    if (p && !canBillProject(p).ok) {
      this.error.set(canBillProject(p).reason ?? 'This project cannot be billed.');
      return;
    }
    this.patch({ projectId: id || null, ...(p ? { currency: p.currency } : {}) });
  }
  protected patchLine(l: InvoiceLine, patch: Partial<InvoiceLine>) {
    const inv = this.invoice();
    if (inv) this.run(() => this.actions.updateLine(inv, l, patch));
  }
  /** "Add item" form: title, price, discount % → amount preview. */
  protected readonly itemTitle = signal('');
  protected readonly itemPrice = signal('');
  protected readonly itemDiscount = signal('');
  protected readonly itemValid = computed(() => {
    const price = this.itemPrice().trim();
    const disc = this.itemDiscount().trim();
    return !!this.itemTitle().trim() && !!price && isValidDecimal(price) && (!disc || (isValidDecimal(disc) && Number(disc) <= 100));
  });
  protected readonly itemAmount = computed(() => {
    const price = this.itemPrice().trim();
    const disc = this.itemDiscount().trim() || '0';
    if (!price || !isValidDecimal(price) || !isValidDecimal(disc)) return '0.00';
    try {
      return lineAmount({ quantity: '1', unitRate: price, discountPercent: disc });
    } catch {
      return '0.00';
    }
  });
  protected addItem() {
    const inv = this.invoice();
    if (!inv || !this.itemValid()) return;
    this.run(() => {
      this.actions.addManualLine(inv, { description: this.itemTitle(), unitRate: this.itemPrice(), discountPercent: this.itemDiscount() });
      this.itemTitle.set('');
      this.itemPrice.set('');
      this.itemDiscount.set('');
    });
  }
  /** Task and time lines carry hours; manual items are always 1 × price. */
  protected showQty(l: InvoiceLine): boolean {
    return l.sourceType === 'task' || l.sourceType === 'time' || l.quantity !== '1';
  }
  protected move(l: InvoiceLine, dir: -1 | 1) {
    const inv = this.invoice();
    if (inv) this.run(() => this.actions.moveLine(inv, l, dir));
  }
  protected removeLine(l: InvoiceLine) {
    const inv = this.invoice();
    if (inv) this.run(() => this.actions.removeLine(inv, l));
  }
  protected addTime() {
    const inv = this.invoice();
    if (!inv) return;
    this.run(() => {
      const n = this.actions.addFromTime(inv);
      if (n) this.toast.success(`Added ${n} ${n === 1 ? 'line' : 'lines'} from billable time.`);
      else this.toast.show('No unbilled billable time to add.');
    });
  }
  private readonly taskDlg = viewChild<ElementRef<HTMLDialogElement>>('taskDlg');
  protected readonly pickerOpen = signal(false);
  protected readonly picked = signal<Set<string>>(new Set());
  /** "Only this project" (default on when the invoice has a project). */
  protected readonly onlyProject = signal(true);
  protected readonly pickable = computed(() => {
    if (!this.pickerOpen()) return [];
    const inv = this.invoice();
    return this.actions.invoiceableTasks(inv?.clientId, inv?.projectId && this.onlyProject() ? inv.projectId : null);
  });
  protected projectName(id: string): string {
    return this.store.get('project', id)?.name ?? 'Unknown project';
  }
  protected taskRate(projectId: string): string {
    const inv = this.invoice();
    if (!inv) return '0';
    return taskLineRate(this.client(), this.store.get('project', projectId), inv.currency);
  }
  protected setOnlyProject(v: boolean) {
    this.onlyProject.set(v);
    this.picked.set(new Set(this.pickable().map((t) => t.id)));
  }

  protected openTaskPicker() {
    this.onlyProject.set(true);
    this.pickerOpen.set(true);
    this.picked.set(new Set(this.pickable().map((t) => t.id)));
    this.taskDlg()?.nativeElement.showModal();
  }
  protected closeTaskPicker() {
    this.taskDlg()?.nativeElement.close();
    this.pickerOpen.set(false);
  }
  protected togglePicked(id: string) {
    this.picked.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  protected toggleAllPicked() {
    this.picked.set(this.picked().size === this.pickable().length ? new Set() : new Set(this.pickable().map((t) => t.id)));
  }
  protected addPickedTasks() {
    const inv = this.invoice();
    if (!inv) return;
    const ids = [...this.picked()];
    this.closeTaskPicker();
    this.run(() => {
      const n = this.actions.addFromTasks(inv, ids);
      this.toast.success(`Added ${n} completed ${n === 1 ? 'task' : 'tasks'}.`);
    });
  }

  protected readonly repeatLabel = REPEAT_LABEL;
  protected readonly repeatKeys = Object.keys(REPEAT_LABEL) as RepeatEvery[];
  protected readonly unbilledExpenseCount = computed(() => {
    const inv = this.invoice();
    if (!inv || !this.editable()) return 0;
    return unbilledExpenses(this.store.list('expense')(), { clientId: inv.clientId, projectId: inv.projectId ?? null, currency: inv.currency }).length;
  });
  protected addExpenses() {
    const inv = this.invoice();
    if (!inv) return;
    this.run(() => {
      const n = this.actions.addFromExpenses(inv);
      if (n) this.toast.success(`Added ${n} billable ${n === 1 ? 'expense' : 'expenses'}.`);
      else this.toast.show(`No billable ${inv.currency} expenses to add.`);
    });
  }
  protected startRepeat(inv: Invoice, every: RepeatEvery) {
    const from = inv.issueDate ?? localToday();
    let next = nextRepeatDate(from, every);
    while (next <= localToday()) next = nextRepeatDate(next, every);
    this.run(() => {
      this.actions.setRepeat(inv, { every, nextDate: next, until: null });
      this.toast.success(`The next draft will be ready on ${this.date(next)}.`);
    });
  }
  protected setRepeat(inv: Invoice, patch: Partial<InvoiceRepeat>) {
    if (!inv.repeat) return;
    this.run(() => this.actions.setRepeat(inv, { ...inv.repeat!, ...patch }));
  }
  protected stopRepeat(inv: Invoice) {
    this.run(() => {
      this.actions.setRepeat(inv, null);
      this.toast.show('This invoice no longer repeats.');
    });
  }

  protected addMilestones() {
    const inv = this.invoice();
    if (!inv) return;
    this.run(() => {
      const n = this.actions.addFromMilestones(inv);
      if (n) this.toast.success(`Added ${n} approved ${n === 1 ? 'milestone' : 'milestones'}.`);
      else this.toast.show('No approved, unbilled milestones with a billing amount.');
    });
  }

  protected async issue() {
    const inv = this.invoice();
    if (!inv || this.busy()) return;
    const ok = await this.confirm.confirm(
      'Issue this invoice?',
      this.actions.isSynced()
        ? 'The server assigns the next invoice number and locks the amounts.'
        : `This device assigns the next number in the ${this.store.workspace()?.issuer.invoicePrefix ?? 'FYR'} series and locks the amounts.`,
      { confirmLabel: 'Issue invoice' },
    );
    if (!ok) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const r = await this.actions.issue(inv.id);
      if (r.status === 'issued') this.toast.success(`Invoice ${r.number ?? ''} issued.`.replace('  ', ' '));
      else this.toast.show('You are offline. Fyrway will issue this invoice when the connection returns.');
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async recordPayment() {
    const inv = this.invoice();
    if (!inv || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.actions.recordPayment(inv.id, { amount: this.payAmount, date: this.payDate, reference: this.payRef.trim(), paymentKey: this.paymentKey });
      this.toast.success(`Payment of ${money(this.payAmount, inv.currency)} recorded.`);
      this.payAmount = '';
      this.payRef = '';
      this.paymentKey = newId();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async voidInvoice() {
    const inv = this.invoice();
    if (!inv) return;
    const reason = await this.confirm.prompt('Void this invoice?', 'Reason', {
      message: 'Voided invoices keep their number and stay in the audit history.',
      confirmLabel: 'Void invoice',
      required: false,
    });
    if (reason === null) return;
    try {
      await this.actions.void(inv.id, reason.trim());
      this.toast.success(`Invoice ${inv.number ?? ''} voided.`);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected async deleteDraft() {
    const inv = this.invoice();
    if (!inv) return;
    const ok = await this.confirm.confirm('Delete this draft?', 'Billed time and milestones on it become available to bill again.', {
      danger: true,
      confirmLabel: 'Delete draft',
    });
    if (!ok) return;
    this.run(() => {
      this.actions.deleteDraft(inv.id);
      this.toast.success('Draft moved to Trash.');
      void this.router.navigateByUrl('/invoices');
    });
  }

  private fileBase(): string {
    const inv = this.invoice();
    return (inv?.number ?? `draft-invoice-${inv?.id.slice(0, 8) ?? ''}`).replace(/[^A-Za-z0-9._-]/g, '_');
  }

  protected async downloadPdf() {
    const d = this.doc();
    if (!d) return;
    await this.platform.files.save(`${this.fileBase()}.pdf`, 'application/pdf', renderInvoicePdf(d));
  }
  protected async print() {
    await this.platform.files.print(this.previewHtml(), this.fileBase());
  }
  protected async share() {
    const d = this.doc();
    if (!d || this.fullyPaid()) return;
    const bytes = renderInvoicePdf(d);
    if (this.platform.files.share) await this.platform.files.share(`${this.fileBase()}.pdf`, 'application/pdf', bytes);
    else await this.platform.files.save(`${this.fileBase()}.pdf`, 'application/pdf', bytes);
  }
}
