"""Relational, Decimal-backed billing projection + authoritative command state."""

from __future__ import annotations

import uuid
from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

CURRENCIES = ["USD", "AED", "KES"]
MONEY = {"max_digits": 16, "decimal_places": 2, "default": Decimal("0.00")}
QTY = {"max_digits": 16, "decimal_places": 4}
PCT = {"max_digits": 7, "decimal_places": 4, "default": Decimal("0")}


class InvoiceStatus(models.TextChoices):
    DRAFT = "draft"
    ISSUED = "issued"
    PARTIALLY_PAID = "partially_paid"
    PAID = "paid"
    VOID = "void"


class InvoiceSource(models.TextChoices):
    SYNC = "sync", "Drafted on a device, issued by the server"
    LOCAL_IMPORT = "local_import", "Issued on a local-only device before sync was enabled"


class Client(models.Model):
    id = models.UUIDField(primary_key=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="billing_clients")
    name = models.CharField(max_length=300)
    email = models.CharField(max_length=254, blank=True)
    default_currency = models.CharField(max_length=3)
    archived_at = models.DateTimeField(null=True, blank=True)
    deleted = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(default_currency__in=CURRENCIES), name="client_currency_valid"),
        ]


class InvoiceSeries(models.Model):
    """Per-issuer (workspace + prefix) atomic invoice counter. Locked with SELECT … FOR UPDATE."""

    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="invoice_series")
    prefix = models.CharField(max_length=12)
    next_seq = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["workspace", "prefix"], name="series_unique_prefix"),
            models.CheckConstraint(condition=Q(next_seq__gte=1), name="series_next_positive"),
        ]


class Invoice(models.Model):
    id = models.UUIDField(primary_key=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="invoices")
    client = models.ForeignKey(Client, on_delete=models.RESTRICT, related_name="invoices")
    # Projects live in sync records; keep the id so archive/type changes never orphan invoices.
    project_id = models.UUIDField(null=True, blank=True)
    project_type_at_issue = models.CharField(max_length=20, blank=True)
    source = models.CharField(max_length=20, choices=InvoiceSource.choices, default=InvoiceSource.SYNC)
    series = models.ForeignKey(InvoiceSeries, null=True, blank=True, on_delete=models.RESTRICT,
                               related_name="invoices")
    seq = models.PositiveIntegerField(null=True, blank=True)
    number = models.CharField(max_length=40, null=True, blank=True)
    currency = models.CharField(max_length=3)
    status = models.CharField(max_length=20, choices=InvoiceStatus.choices, default=InvoiceStatus.DRAFT)
    issue_date = models.DateField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True)
    discount_percent = models.DecimalField(**PCT)
    tax_rate = models.DecimalField(**PCT)
    tax_label = models.CharField(max_length=60, blank=True)
    notes = models.TextField(blank=True)
    payment_instructions = models.TextField(blank=True)
    subtotal = models.DecimalField(**MONEY)
    discount = models.DecimalField(**MONEY)
    taxable_amount = models.DecimalField(**MONEY)
    tax = models.DecimalField(**MONEY)
    total = models.DecimalField(**MONEY)
    paid = models.DecimalField(**MONEY)
    balance = models.DecimalField(**MONEY)
    issuer_snapshot = models.JSONField(null=True, blank=True)
    client_snapshot = models.JSONField(null=True, blank=True)
    lines_snapshot = models.JSONField(null=True, blank=True)
    totals_snapshot = models.JSONField(null=True, blank=True)
    issued_at = models.DateTimeField(null=True, blank=True)
    issued_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                  related_name="+")
    issue_key = models.CharField(max_length=128, blank=True)
    voided_at = models.DateTimeField(null=True, blank=True)
    void_reason = models.TextField(blank=True)
    overdue_flagged_at = models.DateTimeField(null=True, blank=True)
    deleted = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.CheckConstraint(condition=Q(currency__in=CURRENCIES), name="invoice_currency_valid"),
            models.CheckConstraint(condition=Q(status__in=InvoiceStatus.values), name="invoice_status_valid"),
            models.CheckConstraint(condition=Q(status="draft") | Q(number__isnull=False),
                                   name="invoice_number_when_issued"),
            models.CheckConstraint(condition=Q(discount_percent__gte=0, discount_percent__lte=100),
                                   name="invoice_discount_pct_range"),
            models.CheckConstraint(condition=Q(tax_rate__gte=0, tax_rate__lte=100), name="invoice_tax_rate_range"),
            # Drafts may hold credit lines mid-edit; anything issued must be non-negative.
            models.CheckConstraint(condition=Q(status="draft") | Q(subtotal__gte=0, discount__gte=0, tax__gte=0,
                                                                   total__gte=0, paid__gte=0, balance__gte=0),
                                   name="invoice_amounts_nonneg"),
            models.CheckConstraint(condition=Q(status="draft") | Q(paid__lte=F("total")), name="invoice_paid_le_total"),
            models.UniqueConstraint(fields=["series", "number"], name="invoice_series_number_unique"),
            # Drafts have number NULL; NULLs never collide in a unique index (PostgreSQL and MySQL),
            # so no partial condition is needed (MySQL/MariaDB can't do partial indexes).
            models.UniqueConstraint(fields=["workspace", "number"], name="invoice_workspace_number_unique"),
        ]
        indexes = [models.Index(fields=["workspace", "status"], name="invoice_ws_status_idx")]

    @property
    def is_overdue(self) -> bool:
        return (self.status in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID)
                and self.due_date is not None and self.due_date < timezone.localdate()
                and self.balance > 0)


class InvoiceLine(models.Model):
    id = models.UUIDField(primary_key=True)
    invoice = models.ForeignKey(Invoice, on_delete=models.CASCADE, related_name="lines")
    description = models.TextField(blank=True)
    quantity = models.DecimalField(**QTY)
    unit_rate = models.DecimalField(**QTY)
    discount_percent = models.DecimalField(**PCT)
    order = models.FloatField(default=0)
    source_type = models.CharField(max_length=20, default="manual")
    source_ids = models.JSONField(default=list)
    deleted = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["order", "id"]
        constraints = [
            # Quantity may be negative for credit lines (shared billing fixtures); rate may not.
            models.CheckConstraint(condition=Q(unit_rate__gte=0), name="line_rate_nonneg"),
            models.CheckConstraint(condition=Q(discount_percent__gte=0, discount_percent__lte=100),
                                   name="line_discount_pct_range"),
        ]


class Payment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    invoice = models.ForeignKey(Invoice, on_delete=models.RESTRICT, related_name="payments")
    date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    reference = models.CharField(max_length=200, blank=True)
    payment_key = models.CharField(max_length=128)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                    related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["date", "created_at"]
        constraints = [
            models.CheckConstraint(condition=Q(amount__gt=0), name="payment_amount_positive"),
            models.UniqueConstraint(fields=["invoice", "payment_key"], name="payment_key_unique"),
        ]


class IdempotencyKey(models.Model):
    """Stored result of an invoice command, keyed by (workspace, scope, Idempotency-Key)."""

    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="+")
    scope = models.CharField(max_length=20)
    key = models.CharField(max_length=128)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    invoice = models.ForeignKey(Invoice, null=True, on_delete=models.CASCADE, related_name="+")
    request_hash = models.CharField(max_length=64)
    status_code = models.PositiveSmallIntegerField()
    response = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["workspace", "scope", "key"], name="idempotency_unique"),
            models.CheckConstraint(condition=Q(scope__in=["issue", "payment", "void"]), name="idempotency_scope"),
        ]


class AuditAction(models.TextChoices):
    DRAFT_SYNCED = "draft_synced"
    IMPORTED = "imported"
    ISSUED = "issued"
    PAYMENT_RECORDED = "payment_recorded"
    VOIDED = "voided"
    NOTES_UPDATED = "notes_updated"
    OVERDUE = "overdue"
    DRAFT_DELETED = "draft_deleted"


class InvoiceAudit(models.Model):
    """Append-only audit trail. Survives project archive/type changes."""

    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="+")
    invoice = models.ForeignKey(Invoice, on_delete=models.CASCADE, related_name="audit")
    action = models.CharField(max_length=30, choices=AuditAction.choices)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                              related_name="+")
    at = models.DateTimeField(default=timezone.now)
    idempotency_key = models.CharField(max_length=128, blank=True)
    details = models.JSONField(default=dict)

    class Meta:
        ordering = ["at", "id"]
