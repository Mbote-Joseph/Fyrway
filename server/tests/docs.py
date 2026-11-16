"""Builders for valid camelCase client documents (types.ts shapes)."""

from __future__ import annotations

import uuid

NOW = "2026-11-16T10:00:00.000Z"


def uid() -> str:
    return str(uuid.uuid4())


def base(ws_id: str, rec_id: str | None = None, **extra) -> dict:
    return {"id": rec_id or uid(), "workspaceId": str(ws_id), "createdAt": NOW, "updatedAt": NOW, "version": 0,
            "deletedAt": None, **extra}


def _merge(extra: dict, doc: dict) -> dict:
    return {**doc, **extra}


def workspace_doc(ws_id, prefix="FYR", **extra) -> dict:
    return _merge(extra, base(ws_id, str(ws_id), name="Studio", mode="synced", localInvoiceSeq=0, issuer={
        "businessName": "Synthetic Studio", "email": "billing@example.com", "invoicePrefix": prefix,
        "defaultCurrency": "USD", "defaultTaxRate": "0", "defaultTaxLabel": "Tax", "defaultPaymentTermsDays": 14,
        "paymentInstructions": "Bank transfer to account 000-000",
    }, settings={
        "workingDays": [1, 2, 3, 4, 5], "holidays": [], "weeklyCapacityHours": 40, "wipLimit": 0,
        "statusWipLimits": {}, "agingThresholdDays": 7, "timezone": "UTC", "privacyMode": False,
        "traceabilityExpected": False,
    }))


def client_doc(ws_id, **extra) -> dict:
    return _merge(extra, base(ws_id, name="Acme Synthetic", email="ap@example.com", defaultCurrency="USD"))


def project_doc(ws_id, type_="freelance", billing=True, client_id=None, **extra) -> dict:
    return _merge(extra, base(ws_id, name=f"{type_} project", type=type_, status="active", clientId=client_id,
                billingEnabled=billing, currency="USD", hourlyRate="80.00", color="#E8572A", objective="Ship",
                scope="All", reviewCriteria="Accepted", owners=["me"], contacts=[], plannedStart="2026-11-01",
                plannedEnd="2026-12-31", wipLimit=0, tags=[], customFields=[]))


def task_doc(ws_id, project_id, status="backlog", **extra) -> dict:
    return _merge(extra, base(
        ws_id, projectId=project_id, title="Task", description="", status=status, priority="medium",
                workType="planned", constraint="asap", commitment="tentative", milestone=False, blocked=False,
                checklist=[], acceptance=[], tags=[], progress=0, order=1, billable=True, customFields=[],
                origin="manual"))


def dependency_doc(ws_id, project_id, pred, succ, **extra) -> dict:
    return _merge(extra, base(ws_id, projectId=project_id, predecessorId=pred, successorId=succ, type="FS", lagDays=0))


def note_doc(ws_id, **extra) -> dict:
    return _merge(extra, base(
        ws_id, kind="sticky", title="Idea", body="private body text", color="glow", tags=[], pinned=False,
                linkedTaskIds=[], attachmentIds=[], rev=1))


def invoice_doc(ws_id, client_id, project_id=None, currency="USD", discount="0", tax="0", **extra) -> dict:
    return _merge(extra, base(
        ws_id, clientId=client_id, projectId=project_id, number=None, currency=currency, status="draft",
                issueDate=None, dueDate=None, discountPercent=discount, taxRate=tax, taxLabel="VAT", notes="",
                paymentInstructions=""))


def line_doc(ws_id, invoice_id, quantity="1", rate="100.00", discount="0", order=1, **extra) -> dict:
    return _merge(extra, base(ws_id, invoiceId=invoice_id, description="Work", quantity=quantity, unitRate=rate,
                discountPercent=discount, order=order, sourceType="manual", sourceIds=[]))


def event_doc(ws_id, task_id, at, frm, to, project_id=None) -> dict:
    return base(ws_id, entityType="task", entityId=task_id, projectId=project_id, type="status_changed", at=at,
                actor="me", **{"from": frm, "to": to})


def op(entity: str, data: dict | None, base_version: int = 0, deleted: bool = False, rec_id: str | None = None,
       op_id: str | None = None) -> dict:
    return {"opId": op_id or uid(), "entity": entity, "id": rec_id or data["id"], "baseVersion": base_version,
            "data": data, "deleted": deleted}
