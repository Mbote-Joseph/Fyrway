"""Validation + relational projection of billing documents pushed through sync.

* Drafts are device-owned: pushes create/update them and their lines freely.
* Issued invoices are server-owned: only ``notes`` may change through push; every
  financial field must equal the server copy (use the command endpoints instead).
* ``status != draft`` via push is accepted only once, for a brand-new invoice that was
  issued on a local-only device before sync was enabled ("local import"). Its number
  must be unique in the workspace and its totals snapshot must match the server's
  arithmetic; the server series is then advanced past that number.
"""

from __future__ import annotations

from decimal import Decimal

from sync.rules import RecordRejected, RuleContext, live_record
from sync.schemas import DocumentInvalid, validate_fields

from .models import AuditAction, Client, Invoice, InvoiceLine, InvoiceSource, InvoiceStatus, Payment
from .money import compute_totals, fmt
from .self_client import is_self_client
from .services import audit, locked_series, parse_number

IMMUTABLE_AFTER_ISSUE = (
    "number", "currency", "status", "issueDate", "dueDate", "discountPercent", "taxRate", "taxLabel",
    "clientId", "projectId", "issuerSnapshot", "clientSnapshot", "linesSnapshot", "totalsSnapshot",
    "issuedAt", "voidedAt", "voidReason", "issueKey", "projectTypeAtIssue", "paymentInstructions", "deletedAt",
    "paymentMethods", "attention",
)
MUTABLE_AFTER_ISSUE = ("notes", "updatedAt", "receipts", "repeat")
LINE_MONEY_SPEC = {"quantity": "signed_decimal", "unitRate": "decimal", "discountPercent": "percent"}


def _norm(value):
    return None if value in (None, "") else value


# ---------------------------------------------------------------- client

def validate_client(ctx: RuleContext) -> None:
    """The self ("Me (personal)") client always exists: no tombstone, no archive, no billing rate."""
    current = ctx.current.data if ctx.current is not None and not ctx.current.deleted else None
    # Identity comes from the deterministic id (or a stored self record), never from the pushed kind alone.
    is_self = is_self_client(ctx.workspace.pk, ctx.record_id) or (current is not None and current.get("kind") == "self")
    if not is_self:
        if not ctx.deleted and ctx.data.get("kind") == "self":
            raise RecordRejected("only the workspace's built-in client can have kind 'self'")
        return
    if ctx.deleted or (ctx.data or {}).get("deletedAt"):
        raise RecordRejected("the built-in \"Me (personal)\" client cannot be deleted")
    d = ctx.data
    if d.get("kind") != "self":
        raise RecordRejected("the built-in \"Me (personal)\" client must keep kind 'self'")
    if d.get("archivedAt"):
        raise RecordRejected("the built-in \"Me (personal)\" client cannot be archived")
    if d.get("hourlyRate"):
        raise RecordRejected("the built-in \"Me (personal)\" client is never billable (hourlyRate must be empty)")


def project_client(ctx: RuleContext, record) -> None:
    if ctx.deleted:
        Client.objects.filter(pk=ctx.record_id).update(deleted=True)
        return
    d = ctx.data
    Client.objects.update_or_create(
        pk=ctx.record_id,
        defaults={"workspace": ctx.workspace, "name": d["name"][:300], "email": (d.get("email") or "")[:254],
                  "default_currency": d["defaultCurrency"], "archived_at": d.get("archivedAt"),
                  "deleted": bool(d.get("deletedAt"))},
    )


def _ensure_client_row(workspace, client_id) -> Client:
    client = Client.objects.filter(pk=client_id, workspace=workspace).first()
    if client is None:
        rec = live_record(workspace, "client", client_id)
        if rec is None:
            raise RecordRejected("client does not exist in this workspace")
        client = Client.objects.create(id=client_id, workspace=workspace, name=rec.data.get("name", "")[:300],
                                       email=(rec.data.get("email") or "")[:254],
                                       default_currency=rec.data.get("defaultCurrency", "USD"))
    return client


# ---------------------------------------------------------------- invoice

def _check_invoice_refs(ctx: RuleContext) -> None:
    d = ctx.data
    client = live_record(ctx.workspace, "client", d["clientId"])
    if is_self_client(ctx.workspace.pk, d["clientId"], client.data if client is not None else None):
        raise RecordRejected("the \"Me (personal)\" client is never invoiced; choose a client")
    if client is None:
        raise RecordRejected("client does not exist in this workspace")
    if d.get("projectId"):
        project = live_record(ctx.workspace, "project", d["projectId"])
        if project is None:
            raise RecordRejected("project does not exist in this workspace")
        if project.data.get("type") == "personal":
            raise RecordRejected("personal projects cannot be invoiced")


def _validate_local_import(ctx: RuleContext) -> None:
    d = ctx.data
    parsed = parse_number(d.get("number"))
    if parsed is None:
        raise RecordRejected("a locally issued invoice needs a number like PREFIX-0001")
    if Invoice.objects.filter(workspace=ctx.workspace, number=d["number"]).exists():
        raise RecordRejected(f"invoice number {d['number']} is already used in this workspace")
    if not d.get("issuedAt") or not d.get("issueDate"):
        raise RecordRejected("a locally issued invoice needs issuedAt and issueDate")
    lines = d.get("linesSnapshot")
    snapshot = d.get("totalsSnapshot")
    if not isinstance(lines, list) or not lines or not isinstance(snapshot, dict):
        raise RecordRejected("a locally issued invoice needs linesSnapshot and totalsSnapshot")
    for i, line in enumerate(lines):
        if not isinstance(line, dict):
            raise RecordRejected("linesSnapshot entries must be objects")
        try:
            validate_fields(line, LINE_MONEY_SPEC, f"linesSnapshot[{i}].")
        except DocumentInvalid as exc:
            raise RecordRejected(str(exc)) from exc
    totals = compute_totals(lines, d["discountPercent"], d["taxRate"]).as_doc()
    for key in ("subtotal", "discount", "taxableAmount", "tax", "total"):
        if snapshot.get(key) != totals[key]:
            raise RecordRejected(f"totalsSnapshot.{key} {snapshot.get(key)!r} does not match server arithmetic "
                                 f"{totals[key]!r}")
    ctx.extra["import"] = {"prefix": parsed[0], "seq": parsed[1], "totals": totals}


def validate_invoice(ctx: RuleContext) -> None:
    invoice = Invoice.objects.select_for_update().filter(pk=ctx.record_id).first()
    if invoice is not None and invoice.workspace_id != ctx.workspace.pk:
        raise RecordRejected("invoice belongs to another workspace")
    if ctx.deleted:
        if invoice is not None and invoice.status != InvoiceStatus.DRAFT:
            raise RecordRejected("issued invoices cannot be deleted; void them instead")
        return

    d = ctx.data
    if invoice is None or invoice.status == InvoiceStatus.DRAFT:
        if d["status"] != "draft":
            if invoice is None and ctx.current is None:
                _validate_local_import(ctx)
            else:
                raise RecordRejected("invoices are issued only via POST /api/invoices/{id}/issue")
        else:
            if _norm(d.get("number")):
                raise RecordRejected("draft invoices cannot carry a number; the server assigns it on issue")
            if d.get("issuedAt") or d.get("voidedAt"):
                raise RecordRejected("draft invoices cannot have issuedAt/voidedAt")
        if not d.get("deletedAt"):
            _check_invoice_refs(ctx)
        return

    # Issued / paid / void: server is the authority.
    server_doc = ctx.current.data if ctx.current else {}
    for key in IMMUTABLE_AFTER_ISSUE:
        if _norm(d.get(key)) != _norm(server_doc.get(key)):
            raise RecordRejected(f"{key} is locked on {invoice.status} invoices; use the invoice command endpoints")
    merged = dict(server_doc)
    for key in MUTABLE_AFTER_ISSUE:
        if key in d:
            merged[key] = d[key]
    ctx.extra["notes_changed"] = merged.get("notes") != server_doc.get("notes")
    ctx.data = merged


def _recompute_draft_totals(invoice: Invoice) -> None:
    lines = InvoiceLine.objects.filter(invoice=invoice, deleted=False)
    totals = compute_totals(((ln.quantity, ln.unit_rate, ln.discount_percent) for ln in lines),
                            invoice.discount_percent, invoice.tax_rate)
    invoice.subtotal, invoice.discount = totals.subtotal, totals.discount
    invoice.taxable_amount, invoice.tax, invoice.total = totals.taxable_amount, totals.tax, totals.total
    invoice.paid, invoice.balance = totals.paid, totals.balance


def project_invoice(ctx: RuleContext, record) -> None:
    invoice = Invoice.objects.filter(pk=ctx.record_id).first()
    if ctx.deleted:
        if invoice is not None:
            invoice.deleted = True
            invoice.save(update_fields=["deleted", "updated_at"])
            audit(invoice, AuditAction.DRAFT_DELETED, ctx.user)
        return
    d = ctx.data
    imported = ctx.extra.get("import")

    if invoice is not None and invoice.status != InvoiceStatus.DRAFT:
        if ctx.extra.get("notes_changed"):
            invoice.notes = d.get("notes") or ""
            invoice.save(update_fields=["notes", "updated_at"])
            audit(invoice, AuditAction.NOTES_UPDATED, ctx.user)
        return

    created = invoice is None
    if created:
        invoice = Invoice(id=ctx.record_id, workspace=ctx.workspace)
    invoice.client = _ensure_client_row(ctx.workspace, d["clientId"])
    invoice.project_id = d.get("projectId") or None
    invoice.currency = d["currency"]
    invoice.issue_date = d.get("issueDate") or None
    invoice.due_date = d.get("dueDate") or None
    invoice.discount_percent = Decimal(d["discountPercent"])
    invoice.tax_rate = Decimal(d["taxRate"])
    invoice.tax_label = (d.get("taxLabel") or "")[:60]
    invoice.notes = d.get("notes") or ""
    invoice.payment_instructions = d.get("paymentInstructions") or ""
    invoice.deleted = bool(d.get("deletedAt"))

    if imported:
        series = locked_series(ctx.workspace, imported["prefix"])
        if series.next_seq <= imported["seq"]:
            series.next_seq = imported["seq"] + 1
            series.save(update_fields=["next_seq", "updated_at"])
        totals = imported["totals"]
        invoice.source = InvoiceSource.LOCAL_IMPORT
        invoice.status = d["status"]
        invoice.series, invoice.seq, invoice.number = series, imported["seq"], d["number"]
        invoice.subtotal, invoice.discount = Decimal(totals["subtotal"]), Decimal(totals["discount"])
        invoice.taxable_amount, invoice.tax = Decimal(totals["taxableAmount"]), Decimal(totals["tax"])
        invoice.total = Decimal(totals["total"])
        invoice.paid, invoice.balance = Decimal("0.00"), invoice.total
        invoice.issuer_snapshot = d.get("issuerSnapshot")
        invoice.client_snapshot = d.get("clientSnapshot")
        invoice.lines_snapshot = d.get("linesSnapshot")
        invoice.totals_snapshot = d.get("totalsSnapshot")
        invoice.issued_at = d.get("issuedAt")
        invoice.voided_at = d.get("voidedAt") or None
        invoice.void_reason = d.get("voidReason") or ""
        invoice.issue_key = (d.get("issueKey") or "")[:128]
        invoice.project_type_at_issue = d.get("projectTypeAtIssue") or ""
        invoice.save()
        audit(invoice, AuditAction.IMPORTED, ctx.user, number=invoice.number, total=fmt(invoice.total),
              currency=invoice.currency)
        return

    if not created:
        _recompute_draft_totals(invoice)
    invoice.save()
    if created:
        audit(invoice, AuditAction.DRAFT_SYNCED, ctx.user)


# ---------------------------------------------------------------- invoice lines

def validate_invoice_line(ctx: RuleContext) -> None:
    previous_invoice = (ctx.current.data.get("invoiceId") if ctx.current and not ctx.current.deleted else None)
    invoice_id = (ctx.data or {}).get("invoiceId") or previous_invoice
    if previous_invoice and ctx.data and previous_invoice != ctx.data.get("invoiceId"):
        raise RecordRejected("invoice lines cannot move between invoices")
    invoice = Invoice.objects.select_for_update().filter(pk=invoice_id, workspace=ctx.workspace).first() \
        if invoice_id else None
    if invoice is None:
        if ctx.deleted:
            return
        raise RecordRejected("invoice does not exist in this workspace")
    if invoice.status != InvoiceStatus.DRAFT:
        if invoice.source == InvoiceSource.LOCAL_IMPORT and ctx.current is None and not ctx.deleted:
            ctx.extra["import_line"] = True
            return
        raise RecordRejected("invoice lines can only change while the invoice is a draft")
    ctx.extra["invoice"] = invoice


def project_invoice_line(ctx: RuleContext, record) -> None:
    invoice = ctx.extra.get("invoice")
    if ctx.deleted:
        InvoiceLine.objects.filter(pk=ctx.record_id).update(deleted=True)
    else:
        d = ctx.data
        invoice = invoice or Invoice.objects.get(pk=d["invoiceId"])
        InvoiceLine.objects.update_or_create(
            pk=ctx.record_id,
            defaults={"invoice": invoice, "description": d["description"], "quantity": Decimal(d["quantity"]),
                      "unit_rate": Decimal(d["unitRate"]), "discount_percent": Decimal(d["discountPercent"]),
                      "order": float(d["order"]), "source_type": d["sourceType"], "source_ids": d["sourceIds"],
                      "deleted": bool(d.get("deletedAt"))},
        )
    if invoice is not None and invoice.status == InvoiceStatus.DRAFT:
        _recompute_draft_totals(invoice)
        invoice.save()


# ---------------------------------------------------------------- payments

def validate_payment(ctx: RuleContext) -> None:
    if ctx.deleted:
        raise RecordRejected("payments cannot be deleted")
    d = ctx.data
    invoice = Invoice.objects.select_for_update().filter(pk=d["invoiceId"], workspace=ctx.workspace).first()
    if invoice is not None and invoice.source == InvoiceSource.LOCAL_IMPORT and ctx.current is None:
        amount = Decimal(d["amount"])
        if amount > invoice.balance:
            raise RecordRejected("payment exceeds the invoice balance")
        if Payment.objects.filter(invoice=invoice, payment_key=d["paymentKey"]).exists():
            raise RecordRejected("a payment with this paymentKey already exists")
        ctx.extra["invoice"] = invoice
        return
    raise RecordRejected("payments are recorded via POST /api/invoices/{id}/payments")


def project_payment(ctx: RuleContext, record) -> None:
    invoice = ctx.extra["invoice"]
    d = ctx.data
    amount = Decimal(d["amount"])
    Payment.objects.create(id=ctx.record_id, invoice=invoice, date=d["date"], amount=amount,
                           reference=d.get("reference", "")[:200], payment_key=d["paymentKey"][:128],
                           recorded_by=ctx.user)
    invoice.paid += amount
    invoice.balance = invoice.total - invoice.paid
    invoice.save(update_fields=["paid", "balance", "updated_at"])
    audit(invoice, AuditAction.PAYMENT_RECORDED, ctx.user, paymentId=str(ctx.record_id), amount=fmt(amount),
          imported=True)
