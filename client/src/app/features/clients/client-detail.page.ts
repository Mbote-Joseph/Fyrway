import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { nowIso } from '../../core/data/ids';
import { PROJECT_COLORS, PROJECT_TYPE_LABELS, projectDefaults } from '../../core/data/defaults';
import { INVOICE_STATUS_LABEL } from '../../core/domain/invoice';
import { isValidDecimal } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode, type ProjectType } from '../../core/model/types';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { ClientTasksComponent } from './client-tasks.component';
import { invoiceLabel, invoiceRows, money, statusChipClass, subtotalsByCurrency } from '../invoices/billing-util';

const TYPES: ProjectType[] = ['freelance', 'thesis', 'senior', 'side', 'personal'];

@Component({
  selector: 'fy-client-detail',
  imports: [ReactiveFormsModule, RouterLink, EmptyStateComponent, IconComponent, ClientTasksComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './client-detail.page.html',
})
export class ClientDetailPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input.required<string>();

  protected readonly currencies = CURRENCIES;
  protected readonly types = TYPES;
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly statusLabel = INVOICE_STATUS_LABEL;
  protected readonly saved = signal(false);

  protected readonly client = computed(() => this.store.get('client', this.id()));

  protected readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    email: ['', [Validators.email]],
    phone: [''],
    address: [''],
    taxId: [''],
    defaultCurrency: ['USD' as CurrencyCode],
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
      .filter((p) => p.clientId === this.id())
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly invoices = computed(() =>
    invoiceRows(
      this.store.list('invoice')().filter((i) => i.clientId === this.id()),
      this.store.list('invoice_line')(),
      this.store.list('payment')(),
      localToday(),
    ).sort((a, b) => (b.invoice.issueDate ?? '').localeCompare(a.invoice.issueDate ?? '')),
  );
  protected readonly balances = computed(() => subtotalsByCurrency(this.invoices()));

  private loadedFor = '';

  constructor() {
    effect(() => {
      const c = this.client();
      if (!c || this.loadedFor === c.id) return;
      this.loadedFor = c.id;
      this.form.reset({
        name: c.name,
        email: c.email ?? '',
        phone: c.phone ?? '',
        address: c.address ?? '',
        taxId: c.taxId ?? '',
        defaultCurrency: c.defaultCurrency,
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
    this.store.update('client', c.id, {
      name: v.name.trim(),
      email: v.email.trim() || undefined,
      phone: v.phone.trim() || undefined,
      address: v.address.trim() || undefined,
      taxId: v.taxId.trim() || undefined,
      defaultCurrency: v.defaultCurrency,
      notes: v.notes,
    });
    this.form.markAsPristine();
    this.toast.success('Client saved.');
  }

  protected toggleArchive() {
    const c = this.client();
    if (!c) return;
    this.store.update('client', c.id, { archivedAt: c.archivedAt ? null : nowIso() });
    this.toast.success(c.archivedAt ? 'Client restored from archive.' : 'Client archived. Invoices stay visible.');
  }

  protected async remove() {
    const c = this.client();
    if (!c) return;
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
