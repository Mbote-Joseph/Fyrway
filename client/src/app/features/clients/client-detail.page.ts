import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { nowIso } from '../../core/data/ids';
import { CLIENT_KIND_LABELS, PROJECT_COLORS, PROJECT_TYPE_LABELS, projectDefaults } from '../../core/data/defaults';
import { newId } from '../../core/data/ids';
import { INVOICE_STATUS_LABEL } from '../../core/domain/invoice';
import { formatMoney, isValidDecimal, parseDecimal } from '../../core/domain/money';
import { clientPayStats } from '../../core/domain/finance';
import { CURRENCIES, type ClientKind, type Contact, type CurrencyCode, type ProjectType } from '../../core/model/types';
import { FormsModule } from '@angular/forms';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { ClientTasksComponent } from './client-tasks.component';
import { ClientUpdateDialogComponent } from './client-update-dialog.component';
import { PhoneInputComponent } from '../../shared/ui/phone-input.component';
import { clientCards, contactName } from '../../core/domain/vcard';
import { ContactsService } from '../../core/services/contacts.service';
import { FilesComponent } from '../files/files.component';
import { PhoneActionsComponent } from '../../shared/ui/phone-actions.component';
import { isInternationalPhone } from '../../core/domain/phone';
import { invoiceLabel, invoiceRows, money, statusChipClass, subtotalsByCurrency } from '../invoices/billing-util';

const TYPES: ProjectType[] = ['freelance', 'thesis', 'senior', 'side', 'personal'];

@Component({
  selector: 'fy-client-detail',
  imports: [ReactiveFormsModule, FormsModule, RouterLink, EmptyStateComponent, IconComponent, ClientTasksComponent, PhoneInputComponent, PhoneActionsComponent, FilesComponent, ClientUpdateDialogComponent],
  styles: [`
    .contact-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 6px; }
    .warn-text { color: var(--fyr-due-soon); }
    .phone-field { min-width: 260px; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './client-detail.page.html',
})
export class ClientDetailPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly contacts = inject(ContactsService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input.required<string>();

  protected readonly currencies = CURRENCIES;
  protected readonly types = TYPES;
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly statusLabel = INVOICE_STATUS_LABEL;
  protected readonly saved = signal(false);

  protected readonly kindLabels = CLIENT_KIND_LABELS;
  protected readonly client = computed(() => this.store.get('client', this.id()));
  /** The built-in "Me (personal)" client: no billing, can't be deleted or archived. */
  protected readonly isSelf = computed(() => this.client()?.kind === 'self');
  protected readonly members = computed<Contact[]>(() => this.client()?.members ?? []);
  protected readonly phoneOk = computed(() => isInternationalPhone(this.client()?.phone));
  protected memberName = '';
  protected memberRole = '';
  protected memberEmail = '';
  protected memberPhone = '';

  protected readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    email: ['', [Validators.email]],
    phone: [''],
    address: [''],
    taxId: [''],
    kind: ['individual' as Exclude<ClientKind, 'self'>],
    defaultCurrency: ['USD' as CurrencyCode],
    hourlyRate: [''],
    notes: [''],
  });

  protected readonly projectForm = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    type: ['freelance' as ProjectType],
    currency: ['USD' as CurrencyCode],
    hourlyRate: [''],
    billingEnabled: [true],
  });

  protected readonly projects = computed(() =>
    this.store
      .list('project')()
      .filter((p) => p.clientId === this.id() || this.taskProjectIds().has(p.id))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  /** Projects holding at least one task of this client. */
  private readonly taskProjectIds = computed(() => {
    const id = this.id();
    return new Set(this.store.list('task')().filter((t) => t.clientId === id).map((t) => t.projectId));
  });
  protected readonly invoices = computed(() =>
    invoiceRows(
      this.store.list('invoice')().filter((i) => i.clientId === this.id()),
      this.store.list('invoice_line')(),
      this.store.list('payment')(),
      localToday(),
    ).sort((a, b) => (b.invoice.issueDate ?? '').localeCompare(a.invoice.issueDate ?? '')),
  );
  protected readonly balances = computed(() => subtotalsByCurrency(this.invoices()));
  /** How this client pays: days to pay, late share, slow-payer flag. */
  protected readonly payStats = computed(() =>
    clientPayStats(
      this.id(),
      this.invoices().map((r) => ({ invoice: r.invoice, status: r.status, total: parseDecimal(r.totals.total), paid: parseDecimal(r.totals.paid), balance: parseDecimal(r.totals.balance) })),
      this.store.list('payment')(),
    ),
  );
  protected readonly lifetime = computed(() => [...this.payStats().lifetime].filter(([, v]) => v > 0n).sort((a, b) => a[0].localeCompare(b[0])));
  protected pct(share: number) {
    return Math.round(share * 100);
  }
  protected m2(v: bigint, c: CurrencyCode) {
    return formatMoney(v, c);
  }

  private loadedFor = '';

  constructor() {
    effect(() => {
      const c = this.client();
      if (!c || this.loadedFor === c.id) return;
      this.loadedFor = c.id;
      this.form.controls.phone.setValidators(c.kind === 'self' ? [] : [Validators.required]);
      this.form.reset({
        name: c.name,
        email: c.email ?? '',
        phone: c.phone ?? '',
        address: c.address ?? '',
        taxId: c.taxId ?? '',
        kind: c.kind === 'group' ? 'group' : 'individual',
        defaultCurrency: c.defaultCurrency,
        hourlyRate: c.hourlyRate ?? '',
        notes: c.notes ?? '',
      });
      this.projectForm.patchValue({ currency: c.defaultCurrency });
    });
    // Personal projects can never be billed.
    this.projectForm.controls.type.valueChanges.subscribe((t) => {
      const ctl = this.projectForm.controls.billingEnabled;
      if (t === 'personal') {
        ctl.setValue(false);
        ctl.disable();
      } else {
        ctl.enable();
        ctl.setValue(t === 'freelance');
      }
    });
  }

  protected m = money;
  protected chip = statusChipClass;
  protected label = invoiceLabel;
  protected date = formatDate;

  protected save() {
    const c = this.client();
    if (!c || this.form.invalid) return;
    const v = this.form.getRawValue();
    const rate = v.hourlyRate.trim();
    if (rate && !isValidDecimal(rate)) {
      this.toast.error('Enter the hourly rate as a number, for example 85.00.');
      return;
    }
    this.store.update('client', c.id, {
      name: v.name.trim(),
      email: v.email.trim() || undefined,
      phone: v.phone.trim() || undefined,
      address: v.address.trim() || undefined,
      taxId: v.taxId.trim() || undefined,
      defaultCurrency: v.defaultCurrency,
      notes: v.notes,
      ...(c.kind === 'self' ? {} : { kind: v.kind, hourlyRate: rate || null }),
    });
    this.form.markAsPristine();
    this.toast.success('Client saved.');
  }

  protected readonly cards = computed(() => {
    const c = this.client();
    return c ? clientCards(c) : [];
  });
  protected saveContacts() {
    const c = this.client();
    if (c) void this.contacts.save(this.cards(), contactName(c.name));
  }

  protected addMember() {
    const c = this.client();
    const name = this.memberName.trim();
    if (!c || !name) return;
    if (!this.memberPhone.startsWith('+')) {
      this.toast.error('Add the member’s phone number.');
      return;
    }
    const m: Contact = { id: newId(), name, phone: this.memberPhone, role: this.memberRole.trim() || undefined, email: this.memberEmail.trim() || undefined };
    this.store.update('client', c.id, { members: [...(c.members ?? []), m] });
    this.memberName = this.memberRole = this.memberEmail = this.memberPhone = '';
    this.toast.success(`${name} added to ${c.name}.`);
  }

  protected removeMember(m: Contact) {
    const c = this.client();
    if (!c) return;
    this.store.update('client', c.id, { members: (c.members ?? []).filter((x) => x.id !== m.id) });
    this.toast.success(`${m.name} removed.`, { label: 'Undo', run: () => this.store.update('client', c.id, { members: [...(this.client()?.members ?? []), m] }) });
  }

  protected toggleArchive() {
    const c = this.client();
    if (!c || c.kind === 'self') return;
    this.store.update('client', c.id, { archivedAt: c.archivedAt ? null : nowIso() });
    this.toast.success(c.archivedAt ? 'Client restored from archive.' : 'Client archived. Invoices stay visible.');
  }

  protected async remove() {
    const c = this.client();
    if (!c || c.kind === 'self') return;
    if (this.invoices().length) {
      this.toast.error('This client has invoices. Archive the client instead so the invoices stay auditable.');
      return;
    }
    const ok = await this.confirm.confirm(`Move ${c.name} to Trash?`, 'You can restore it from Settings → Trash.', { danger: true, confirmLabel: 'Move to Trash' });
    if (!ok) return;
    this.store.remove('client', c.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('client', c.id) });
    void this.router.navigateByUrl('/clients');
  }

  protected addProject() {
    const c = this.client();
    if (!c || this.projectForm.invalid) return;
    const v = this.projectForm.getRawValue();
    const rate = v.hourlyRate.trim();
    if (rate && !isValidDecimal(rate)) {
      this.toast.error('Enter the hourly rate as a number, for example 85.00.');
      return;
    }
    const p = this.store.create('project', {
      ...projectDefaults(v.type),
      name: v.name.trim(),
      clientId: c.id,
      currency: v.currency,
      hourlyRate: rate || null,
      billingEnabled: v.type === 'personal' ? false : v.billingEnabled,
      color: PROJECT_COLORS[this.projects().length % PROJECT_COLORS.length],
    });
    this.projectForm.reset({ name: '', type: 'freelance', currency: c.defaultCurrency, hourlyRate: '', billingEnabled: true });
    this.toast.success(`Project ${p.name} added.`);
  }
}
