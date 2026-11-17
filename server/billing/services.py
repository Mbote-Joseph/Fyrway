"""Invoice authority: issue, record payment, void. Each command is idempotent and atomic.

Lock order everywhere (push and commands): workspace row → invoice row → series row.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import uuid
from datetime import date, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db import IntegrityError, transaction
from django.utils import timezone

from core.errors import ApiError, Conflict, Unprocessable
from sync.models import SyncRecord
from sync.services import lock_workspace, now_iso, write_record
from workspaces.access import require_role
from workspaces.models import Role

from .models import (
    AuditAction,
    IdempotencyKey,
    Invoice,
    InvoiceAudit,
    InvoiceLine,
    InvoiceSeries,
    InvoiceStatus,
    Payment,
)
from .money import compute_totals, fmt
from .self_client import is_self_client

logger = logging.getLogger("fyrway.billing")

IDEMPOTENCY_KEY_RE = re.compile(r"^[A-Za-z0-9_\-:.]{8,128}$")
NUMBER_RE = re.compile(r"^(?P<prefix>[A-Za-z0-9]{1,12})-(?P<seq>\d{1,9})$")


def format_number(prefix: str, seq: int) -> str:
    return f"{prefix}-{seq:04d}"


def parse_number(number: str | None) -> tuple[str, int] | None:
    m = NUMBER_RE.match(number or "")
    return (m.group("prefix"), int(m.group("seq"))) if m else None


def workspace_today(workspace) -> date:
    rec = SyncRecord.objects.filter(entity="workspace", record_id=workspace.pk).first()
    tz_name = ((rec.data or {}).get("settings") or {}).get("timezone") if rec else None
    try:
        tz = ZoneInfo(tz_name) if tz_name else timezone.get_default_timezone()
    except (ZoneInfoNotFoundError, ValueError):
        tz = timezone.get_default_timezone()
    return timezone.now().astimezone(tz).date()


def audit(invoice: Invoice, action: str, actor=None, key: str = "", **details) -> None:
    InvoiceAudit.objects.create(workspace_id=invoice.workspace_id, invoice=invoice, action=action, actor=actor,
                                idempotency_key=key, details=details)


def locked_series(workspace, prefix: str) -> InvoiceSeries:
    """Return the (workspace, prefix) series row locked FOR UPDATE, creating it past the highest
    number already used with that prefix (e.g. numbers issued locally before sync)."""
    series = InvoiceSeries.objects.select_for_update().filter(workspace=workspace, prefix=prefix).first()
    if series is None:
        highest = 0
        for number in Invoice.objects.filter(workspace=workspace, number__startswith=f"{prefix}-").values_list(
                "number", flat=True):
            parsed = parse_number(number)
            if parsed and parsed[0] == prefix:
                highest = max(highest, parsed[1])
        InvoiceSeries.objects.get_or_create(workspace=workspace, prefix=prefix, defaults={"next_seq": highest + 1})
        series = InvoiceSeries.objects.select_for_update().get(workspace=workspace, prefix=prefix)
    return series


def invoice_doc(invoice: Invoice) -> dict:
    rec = SyncRecord.objects.get(entity="invoice", record_id=invoice.pk)
    return rec.data


def _payment_docs(invoice: Invoice) -> list[dict]:
    recs = SyncRecord.objects.filter(entity="payment", workspace_id=invoice.workspace_id,
                                     data__invoiceId=str(invoice.pk), deleted=False)
    return sorted((r.data for r in recs), key=lambda d: (d.get("date", ""), d.get("createdAt", "")))


def invoice_view(invoice: Invoice) -> dict:
    rec = SyncRecord.objects.get(entity="invoice", record_id=invoice.pk)
    return {"invoice": rec.data, "version": rec.version, "overdue": invoice.is_overdue,
            "payments": _payment_docs(invoice)}


def _write_invoice_doc(workspace, invoice: Invoice, user, updates: dict) -> SyncRecord:
    current = SyncRecord.objects.select_for_update().get(entity="invoice", record_id=invoice.pk)
    doc = {**current.data, **updates, "updatedAt": now_iso()}
    return write_record(workspace, "invoice", invoice.pk, doc, user=user, current=current)


# ---------------------------------------------------------------- idempotent command runner

def _request_hash(scope: str, invoice_id, payload: dict) -> str:
    raw = json.dumps({"scope": scope, "invoice": str(invoice_id), "payload": payload}, sort_keys=True,
                     default=str)
    return hashlib.sha256(raw.encode()).hexdigest()


def run_command(scope: str, user, invoice_id, key: str | None, payload: dict, handler, success_status=200):
    """Returns (response_body, status_code, replayed)."""
    if not key or not IDEMPOTENCY_KEY_RE.match(key):
        raise ApiError("A valid Idempotency-Key header (8-128 chars of A-Z a-z 0-9 _ - : .) is required.",
                       code="idempotency_key_required", status_code=400)
    peek = Invoice.objects.filter(pk=invoice_id).values("workspace_id").first()
    if peek is None:
        raise ApiError("Invoice not found.", code="not_found", status_code=404)
    membership = require_role(user, peek["workspace_id"], Role.EDITOR)
    req_hash = _request_hash(scope, invoice_id, payload)
    try:
        with transaction.atomic():
            workspace = lock_workspace(membership.workspace_id)
            invoice = Invoice.objects.select_for_update().get(pk=invoice_id)
            prior = IdempotencyKey.objects.filter(workspace=workspace, scope=scope, key=key).first()
            if prior is not None:
                if prior.request_hash != req_hash:
                    raise Unprocessable("This Idempotency-Key was already used for a different request.",
                                        code="idempotency_key_reused")
                return prior.response, prior.status_code, True
            body = handler(workspace, invoice, user, key, payload)
            IdempotencyKey.objects.create(workspace=workspace, scope=scope, key=key, user=user, invoice=invoice,
                                          request_hash=req_hash, status_code=success_status, response=body)
            return body, success_status, False
    except IntegrityError as exc:
        # Same key raced on a *different* invoice of the same workspace: unique constraint fired.
        prior = IdempotencyKey.objects.filter(workspace_id=membership.workspace_id, scope=scope, key=key).first()
        if prior is None:
            raise Conflict("The command conflicted with existing data.", code="constraint_violation") from exc
        if prior.request_hash == req_hash:
            return prior.response, prior.status_code, True
        raise Unprocessable("This Idempotency-Key was already used for a different request.",
                            code="idempotency_key_reused") from exc


# ---------------------------------------------------------------- issue

def _project_record(workspace, project_id):
    if not project_id:
        return None
    return SyncRecord.objects.filter(entity="project", record_id=project_id, workspace=workspace).first()


def _issue(workspace, invoice: Invoice, user, key: str, payload: dict) -> dict:
    if invoice.deleted:
        raise Conflict("Invoice was deleted.", code="invalid_state")
    if invoice.status != InvoiceStatus.DRAFT:
        raise Conflict(f"Invoice is {invoice.status}; only drafts can be issued.", code="invalid_state")

    project_type = None
    if invoice.project_id:
        project = _project_record(workspace, invoice.project_id)
        if project is None or project.deleted:
            raise Unprocessable("The invoice's project does not exist.", code="unknown_project")
        project_type = project.data.get("type")
        if project_type == "personal":
            raise Unprocessable("Personal projects cannot be invoiced.", code="personal_project_billing")

    client = SyncRecord.objects.filter(entity="client", record_id=invoice.client_id, workspace=workspace,
                                       deleted=False).first()
    if client is None:
        raise Unprocessable("The invoice's client does not exist.", code="unknown_client")
    if is_self_client(workspace.pk, invoice.client_id, client.data):
        raise Unprocessable('Your own work ("Me (personal)") is never invoiced.', code="self_client_billing")

    line_rows = list(InvoiceLine.objects.filter(invoice=invoice, deleted=False).order_by("order", "id"))
    if not line_rows:
        raise Unprocessable("An invoice needs at least one line to be issued.", code="no_lines")
    line_docs = {str(r.record_id): r.data for r in SyncRecord.objects.filter(
        entity="invoice_line", record_id__in=[ln.id for ln in line_rows], deleted=False)}
    lines_snapshot = [line_docs[str(ln.id)] for ln in line_rows if str(ln.id) in line_docs]

    ws_rec = SyncRecord.objects.filter(entity="workspace", record_id=workspace.pk, deleted=False).first()
    issuer = (ws_rec.data or {}).get("issuer") if ws_rec else None
    if not issuer or not issuer.get("invoicePrefix") or not issuer.get("businessName"):
        raise Unprocessable("Sync the workspace issuer details (business name, invoice prefix) before issuing.",
                            code="issuer_missing")
    prefix = issuer["invoicePrefix"]

    issue_date = payload.get("issueDate") or workspace_today(workspace)
    if isinstance(issue_date, str):
        issue_date = date.fromisoformat(issue_date)
    due_date = payload.get("dueDate") or invoice.due_date
    if isinstance(due_date, str):
        due_date = date.fromisoformat(due_date)
    if due_date is None:
        due_date = issue_date + timedelta(days=int(issuer.get("defaultPaymentTermsDays") or 0))
    if due_date < issue_date:
        raise Unprocessable("dueDate cannot be before issueDate.", code="invalid_dates")

    totals = compute_totals(((ln.quantity, ln.unit_rate, ln.discount_percent) for ln in line_rows),
                            invoice.discount_percent, invoice.tax_rate)

    if totals.total < 0:
        raise Unprocessable("Invoice total cannot be negative.", code="negative_total")

    series = locked_series(workspace, prefix)
    seq = series.next_seq
    series.next_seq = seq + 1
    series.save(update_fields=["next_seq", "updated_at"])
    number = format_number(prefix, seq)

    cd = client.data
    client_snapshot = {"name": cd.get("name", ""), "email": cd.get("email"), "phone": cd.get("phone"),
                       "address": cd.get("address"), "taxId": cd.get("taxId")}
    issued_at = timezone.now()

    invoice.status = InvoiceStatus.ISSUED
    invoice.series = series
    invoice.seq = seq
    invoice.number = number
    invoice.issue_date = issue_date
    invoice.due_date = due_date
    invoice.subtotal, invoice.discount = totals.subtotal, totals.discount
    invoice.taxable_amount, invoice.tax, invoice.total = totals.taxable_amount, totals.tax, totals.total
    invoice.paid, invoice.balance = totals.paid, totals.balance
    invoice.issuer_snapshot = issuer
    invoice.client_snapshot = client_snapshot
    invoice.lines_snapshot = lines_snapshot
    invoice.totals_snapshot = totals.as_doc()
    invoice.issued_at = issued_at
    invoice.issued_by = user
    invoice.issue_key = key
    invoice.project_type_at_issue = project_type or ""
    invoice.save()

    rec = _write_invoice_doc(workspace, invoice, user, {
        "status": "issued",
        "number": number,
        "issueDate": issue_date.isoformat(),
        "dueDate": due_date.isoformat(),
        "issuerSnapshot": issuer,
        "clientSnapshot": client_snapshot,
        "linesSnapshot": lines_snapshot,
        "totalsSnapshot": totals.as_doc(),
        "issuedAt": issued_at.isoformat().replace("+00:00", "Z"),
        "issueKey": key,
        "issuePending": False,
        "projectTypeAtIssue": project_type,
        "paymentInstructions": invoice.payment_instructions or issuer.get("paymentInstructions") or "",
    })
    audit(invoice, AuditAction.ISSUED, user, key, number=number, total=fmt(totals.total),
          currency=invoice.currency, projectType=project_type)
    logger.info("invoice issued invoice=%s number=%s", invoice.pk, number)
    return {"invoice": rec.data, "version": rec.version, "overdue": invoice.is_overdue, "payments": []}


def issue_invoice(user, invoice_id, key, issue_date=None, due_date=None):
    payload = {"issueDate": issue_date.isoformat() if issue_date else None,
               "dueDate": due_date.isoformat() if due_date else None}
    return run_command("issue", user, invoice_id, key, payload, _issue)


# ---------------------------------------------------------------- payments

def _record_payment(workspace, invoice: Invoice, user, key: str, payload: dict) -> dict:
    if invoice.status not in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID):
        raise Conflict(f"Payments cannot be recorded on a {invoice.status} invoice.", code="invalid_state")
    amount = Decimal(payload["amount"])
    if amount <= 0:
        raise Unprocessable("Payment amount must be greater than 0.", code="invalid_amount")
    if amount > invoice.balance:
        raise Unprocessable(f"Payment {amount:.2f} exceeds the balance {invoice.balance:.2f}.",
                            code="overpayment")
    payment_id = payload.get("id") or str(uuid.uuid4())
    if Payment.objects.filter(pk=payment_id).exists() or SyncRecord.objects.filter(
            entity="payment", record_id=payment_id).exists():
        raise Conflict("A payment with this id already exists.", code="duplicate_payment_id")

    pay_date = date.fromisoformat(payload["date"]) if payload.get("date") else workspace_today(workspace)
    payment = Payment.objects.create(id=payment_id, invoice=invoice, date=pay_date, amount=amount,
                                     reference=payload.get("reference") or "", payment_key=key, recorded_by=user)
    invoice.paid = invoice.paid + amount
    invoice.balance = invoice.total - invoice.paid
    invoice.status = InvoiceStatus.PAID if invoice.balance == 0 else InvoiceStatus.PARTIALLY_PAID
    invoice.totals_snapshot = {**(invoice.totals_snapshot or {}), "paid": fmt(invoice.paid),
                               "balance": fmt(invoice.balance)}
    invoice.save()

    stamp = now_iso()
    payment_rec = write_record(workspace, "payment", payment.pk, {
        "id": str(payment.pk), "workspaceId": str(workspace.pk), "createdAt": stamp, "updatedAt": stamp,
        "version": 0, "deletedAt": None, "invoiceId": str(invoice.pk), "date": pay_date.isoformat(),
        "amount": fmt(amount), "reference": payment.reference, "paymentKey": key,
    }, user=user)
    rec = _write_invoice_doc(workspace, invoice, user, {"status": invoice.status,
                                                         "totalsSnapshot": invoice.totals_snapshot})
    audit(invoice, AuditAction.PAYMENT_RECORDED, user, key, paymentId=str(payment.pk), amount=fmt(amount),
          balance=fmt(invoice.balance), status=invoice.status)
    return {"invoice": rec.data, "version": rec.version, "overdue": invoice.is_overdue,
            "payment": payment_rec.data, "payments": _payment_docs(invoice)}


def record_payment(user, invoice_id, key, *, amount: Decimal, pay_date=None, reference="", payment_id=None):
    payload = {"amount": f"{amount:.2f}", "date": pay_date.isoformat() if pay_date else None,
               "reference": reference or "", "id": str(payment_id) if payment_id else None}
    return run_command("payment", user, invoice_id, key, payload, _record_payment, success_status=201)


# ---------------------------------------------------------------- void

def _void(workspace, invoice: Invoice, user, key: str, payload: dict) -> dict:
    if invoice.status not in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID):
        raise Conflict(f"A {invoice.status} invoice cannot be voided.", code="invalid_state")
    if invoice.payments.exists():
        raise Conflict("Invoices with recorded payments cannot be voided.", code="has_payments")
    invoice.status = InvoiceStatus.VOID
    invoice.voided_at = timezone.now()
    invoice.void_reason = payload.get("reason") or ""
    invoice.save()
    rec = _write_invoice_doc(workspace, invoice, user, {
        "status": "void", "voidedAt": invoice.voided_at.isoformat().replace("+00:00", "Z"),
        "voidReason": invoice.void_reason,
    })
    audit(invoice, AuditAction.VOIDED, user, key, reason=invoice.void_reason, number=invoice.number)
    return {"invoice": rec.data, "version": rec.version, "overdue": False, "payments": []}


def void_invoice(user, invoice_id, key, reason=""):
    return run_command("void", user, invoice_id, key, {"reason": reason or ""}, _void)


# ---------------------------------------------------------------- overdue (job)

def flag_overdue(today: date | None = None) -> int:
    """Record an audit entry the first time an invoice becomes overdue. The client derives the
    ``overdue`` display state itself; the stored lifecycle status is not changed."""
    today = today or timezone.localdate()
    count = 0
    qs = Invoice.objects.filter(status__in=[InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID],
                                due_date__lt=today, balance__gt=0, overdue_flagged_at__isnull=True, deleted=False)
    for invoice in qs.iterator():
        with transaction.atomic():
            inv = Invoice.objects.select_for_update().get(pk=invoice.pk)
            if inv.overdue_flagged_at is not None:
                continue
            inv.overdue_flagged_at = timezone.now()
            inv.save(update_fields=["overdue_flagged_at", "updated_at"])
            audit(inv, AuditAction.OVERDUE, None, dueDate=inv.due_date.isoformat(), balance=fmt(inv.balance))
            count += 1
    return count
