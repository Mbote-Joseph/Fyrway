"""Per-entity document validation for pushed records.

Mirrors ``client/src/app/core/model/types.ts``. Every field listed is checked for presence
and type. A trailing ``?`` marks an optional/nullable field (TypeScript ``x?: T | null``).
Unknown extra keys are tolerated for forward compatibility (newer clients), but the whole
document is size-bounded by ``SYNC_MAX_RECORD_BYTES``.
"""

from __future__ import annotations

import re
import uuid
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from .models import ENTITY_TYPES


class DocumentInvalid(Exception):
    pass


CURRENCIES = ("USD", "AED", "KES")
# "self" = the built-in "Me (personal)" client of a workspace (never billable).
CLIENT_KINDS = ("individual", "group", "self")
PROJECT_TYPES = ("freelance", "thesis", "senior", "side", "personal")
PROJECT_STATUSES = ("planning", "active", "on_hold", "completed", "archived")
TASK_STATUSES = ("backlog", "ready", "in_progress", "in_review", "done", "cancelled")
EVENT_TYPES = (
    "created", "updated", "deleted", "restored", "status_changed", "blocked", "unblocked",
    "feedback_requested", "feedback_resolved", "requirement_changed", "wip_override", "rescheduled",
    "baseline_captured", "invoice_issued", "payment_recorded", "comment", "archived", "handoff_missed",
    "message_sent",
)
INVOICE_STATUSES = ("draft", "issued", "partially_paid", "paid", "void")

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DECIMAL_RE = re.compile(r"^\d{1,12}(\.\d{1,4})?$")
_SIGNED_DECIMAL_RE = re.compile(r"^-?\d{1,12}(\.\d{1,4})?$")
_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


class F:
    """Field spec: kind, optional flag and optional enum choices / bounds."""

    __slots__ = ("choices", "hi", "kind", "lo", "optional")

    def __init__(self, kind: str, optional: bool = False, choices=None, lo=None, hi=None):
        self.kind, self.optional, self.choices, self.lo, self.hi = kind, optional, choices, lo, hi


def _spec(value) -> F:
    if isinstance(value, F):
        return value
    optional = value.endswith("?")
    return F(value.rstrip("?"), optional)


def E(*choices: str, optional: bool = False) -> F:
    return F("enum", optional, choices)


def Eo(*choices: str) -> F:
    return E(*choices, optional=True)


def _is_uuid(v) -> bool:
    if not isinstance(v, str):
        return False
    try:
        uuid.UUID(v)
    except ValueError:
        return False
    return True


def _is_date(v) -> bool:
    if not isinstance(v, str) or not _DATE_RE.match(v):
        return False
    try:
        date.fromisoformat(v)
    except ValueError:
        return False
    return True


def _is_datetime(v) -> bool:
    if not isinstance(v, str) or len(v) < 10 or len(v) > 40:
        return False
    try:
        datetime.fromisoformat(v)
    except ValueError:
        return False
    return True


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def parse_decimal(v, signed: bool = False) -> Decimal | None:
    if not isinstance(v, str) or not (_SIGNED_DECIMAL_RE if signed else _DECIMAL_RE).match(v):
        return None
    try:
        return Decimal(v)
    except InvalidOperation:  # pragma: no cover - regex guards this
        return None


def _check(kind: str, f: F, v) -> str | None:
    """Return an error message or None."""
    if kind == "str":
        return None if isinstance(v, str) else "must be a string"
    if kind == "uuid":
        return None if _is_uuid(v) else "must be a UUID string"
    if kind == "int":
        if not isinstance(v, int) or isinstance(v, bool):
            return "must be an integer"
    elif kind == "num":
        if not _is_num(v):
            return "must be a number"
    elif kind == "bool":
        return None if isinstance(v, bool) else "must be a boolean"
    elif kind == "list":
        return None if isinstance(v, list) else "must be an array"
    elif kind == "dict":
        return None if isinstance(v, dict) else "must be an object"
    elif kind == "date":
        return None if _is_date(v) else "must be a YYYY-MM-DD date"
    elif kind == "datetime":
        return None if _is_datetime(v) else "must be an ISO-8601 instant"
    elif kind == "hhmm":
        return None if isinstance(v, str) and _HHMM_RE.match(v) else "must be HH:mm"
    elif kind == "sha256":
        return None if isinstance(v, str) and _SHA256_RE.match(v) else "must be a lowercase hex SHA-256"
    elif kind == "signed_decimal":
        return None if parse_decimal(v, signed=True) is not None else "must be a decimal string"
    elif kind in ("decimal", "percent", "positive"):
        d = parse_decimal(v)
        if d is None:
            return "must be a non-negative decimal string (max 12 integer digits, 4 decimals)"
        if kind == "percent" and d > 100:
            return "must be between 0 and 100"
        if kind == "positive" and d <= 0:
            return "must be greater than 0"
        return None
    elif kind == "enum":
        return None if v in f.choices else f"must be one of {', '.join(f.choices)}"
    else:  # pragma: no cover - programming error
        raise AssertionError(f"unknown kind {kind}")
    if f.lo is not None and v < f.lo:
        return f"must be >= {f.lo}"
    if f.hi is not None and v > f.hi:
        return f"must be <= {f.hi}"
    return None


BASE = {
    "id": "uuid",
    "workspaceId": "uuid",
    "createdAt": "datetime",
    "updatedAt": "datetime",
    "version": F("int", lo=0),
    "deletedAt": "datetime?",
}

ISSUER = {
    "businessName": "str",
    "invoicePrefix": "str",
    "defaultCurrency": E(*CURRENCIES),
    "defaultPaymentTermsDays": F("int", lo=0, hi=3650),
    "defaultTaxRate": F("percent", optional=True),
}

WORKSPACE_SETTINGS = {
    "workingDays": "list",
    "holidays": "list",
    "weeklyCapacityHours": F("num", lo=0),
    "wipLimit": F("int", lo=0),
    "statusWipLimits": "dict",
    "agingThresholdDays": F("int", lo=0),
    "timezone": "str",
    "privacyMode": "bool",
    "traceabilityExpected": "bool",
    "baseCurrency": Eo(*CURRENCIES),
    "exchangeRates": "dict?",
}

ORIGIN_WBS = ("manual", "template", "generated", "ai_suggested")

SCHEMAS: dict[str, dict] = {
    "workspace": {
        "name": "str", "mode": E("local", "synced"), "issuer": "dict", "settings": "dict",
        "localInvoiceSeq": F("int", lo=0), "demo": "bool?",
    },
    "client": {
        "name": "str", "kind": Eo(*CLIENT_KINDS), "email": "str?", "phone": "str?", "address": "str?",
        "taxId": "str?", "defaultCurrency": E(*CURRENCIES), "hourlyRate": F("decimal", optional=True),
        "members": "list?", "notes": "str?", "archivedAt": "datetime?",
    },
    "project": {
        "name": "str", "type": E(*PROJECT_TYPES), "status": E(*PROJECT_STATUSES), "clientId": "uuid?",
        "billingEnabled": "bool", "currency": E(*CURRENCIES), "hourlyRate": F("decimal", optional=True),
        "color": "str", "objective": "str", "scope": "str", "outOfScope": "str?", "reviewCriteria": "str",
        "owners": "list", "contacts": "list", "plannedStart": "date?", "plannedEnd": "date?",
        "actualStart": "date?", "actualEnd": "date?", "wipLimit": F("int", lo=0), "tags": "list",
        "customFields": "list", "templateId": "str?", "archivedAt": "datetime?",
        "statusBeforeArchive": Eo(*PROJECT_STATUSES), "demo": "bool?",
    },
    "wbs_node": {
        "projectId": "uuid", "parentId": "uuid?", "kind": E("phase", "deliverable", "work_package"),
        "title": "str", "description": "str?", "order": "num", "milestone": "bool", "milestoneDate": "date?",
        "approved": "bool", "approvedAt": "datetime?", "locked": "bool", "origin": E(*ORIGIN_WBS),
        "missing": "list?", "billingAmount": F("decimal", optional=True), "invoiceLineId": "uuid?",
    },
    "task": {
        "projectId": "uuid", "clientId": "uuid?", "wbsNodeId": "uuid?", "parentTaskId": "uuid?", "title": "str",
        "description": "str", "invoiceLineId": "uuid?",
        "status": E(*TASK_STATUSES), "priority": E("urgent", "high", "medium", "low"),
        "workType": E("planned", "unplanned"), "assignee": "str?", "startDate": "date?", "dueDate": "date?",
        "dueTime": F("hhmm", optional=True), "durationDays": F("num", optional=True, lo=0),
        "estimateMinutes": F("num", optional=True, lo=0),
        "constraint": E("asap", "start_no_earlier_than", "finish_no_later_than", "fixed"),
        "constraintDate": "date?", "commitment": E("tentative", "committed"), "milestone": "bool",
        "blocked": "bool", "blockedReason": "str?", "blockedSince": "datetime?", "blockedBy": "str?",
        "checklist": "list", "acceptance": "list", "tags": "list", "recurrence": "dict?",
        "recurrenceSourceId": "uuid?", "progress": F("num", lo=0, hi=100), "order": "num",
        "nextAction": "str?", "reviewNotes": "str?", "feedbackRequestedAt": "datetime?",
        "feedbackResolvedAt": "datetime?", "feedbackFrom": "str?", "billable": "bool", "customFields": "list",
        "startedAt": "datetime?", "completedAt": "datetime?", "archivedAt": "datetime?",
        "wipOverrideReason": "str?",
        "origin": E("manual", "template", "generated", "ai_suggested", "inbox", "retro", "learning"), "demo": "bool?",
    },
    "dependency": {
        "projectId": "uuid", "predecessorId": "uuid", "successorId": "uuid", "type": E("FS", "SS", "FF", "SF"),
        "lagDays": "num",
    },
    "inbox_item": {
        "text": "str", "kind": E("task", "idea", "note"), "workType": E("planned", "unplanned"),
        "capturedAt": "datetime", "state": E("open", "triaged", "archived"), "triagedToType": Eo("task", "note"),
        "triagedToId": "uuid?",
    },
    "requirement": {
        "projectId": "uuid", "ref": "str", "title": "str", "description": "str", "source": "str",
        "priority": E("must", "should", "could", "wont"), "acceptanceCriteria": "list",
        "reviewStatus": E("draft", "in_review", "approved", "changed", "rejected"),
        "origin": E("manual", "import", "ai_suggested"), "importId": "uuid?", "provenance": "str?",
        "approvedAt": "datetime?", "changedAt": "datetime?",
    },
    "trace_link": {
        "projectId": "uuid", "requirementId": "uuid", "targetType": E("wbs_node", "task", "evidence"),
        "targetId": "uuid?", "evidence": "str?", "verified": "bool",
    },
    "import_source": {
        "projectId": "uuid", "filename": "str", "format": E("paste", "txt", "md", "docx", "pdf"),
        "originalText": "str", "unreadablePages": "list", "importedAt": "datetime", "attachmentId": "uuid?",
    },
    "baseline": {
        "projectId": "uuid", "number": F("int", lo=0), "name": "str", "capturedAt": "datetime", "entries": "list",
    },
    "note": {
        "projectId": "uuid?", "taskId": "uuid?", "kind": E("text", "sticky", "sketch"), "title": "str",
        "body": "str", "bodyHtml": "str?", "color": E("glow", "ember", "mint", "sky", "lilac", "cream"), "tags": "list",
        "pinned": "bool", "layout": "dict?", "sketch": "dict?", "previewDataUrl": "str?",
        "transcription": "str?", "linkedTaskIds": "list", "attachmentIds": "list", "rev": F("int", lo=0),
        "conflictOf": "uuid?", "demo": "bool?",
    },
    "attachment": {
        "ownerType": E("project", "task", "note", "requirement", "invoice", "client", "workspace", "expense"),
        "ownerId": "uuid",
        "filename": "str", "mime": "str", "size": F("int", lo=0), "sha256": "sha256", "localKey": "str?",
        "remoteKey": "str?", "uploadState": E("local", "pending", "uploaded", "failed"),
    },
    "reminder": {
        "targetType": E("task", "milestone", "project", "invoice"), "targetId": "uuid", "title": "str",
        "body": "str", "anchorAt": "datetime", "offsetMinutes": "num", "timezone": "str",
        "localTime": F("hhmm", optional=True), "recurrence": "dict?", "nextFireAt": "datetime?",
        "mode": E("notification", "alarm"), "sound": "bool",
        "state": E("scheduled", "delivered", "snoozed", "dismissed", "cancelled", "missed"),
        "snoozedUntil": "datetime?", "lastDeliveredAt": "datetime?", "scheduledKey": "str?", "osId": "int",
    },
    "time_entry": {
        "projectId": "uuid", "taskId": "uuid?", "startedAt": "datetime", "endedAt": "datetime?",
        "minutes": F("num", lo=0), "note": "str?", "billable": "bool", "source": E("timer", "manual", "correction"),
        "invoiceLineId": "uuid?",
    },
    "event": {
        "entityType": E(*ENTITY_TYPES), "entityId": "uuid", "projectId": "uuid?", "type": E(*EVENT_TYPES),
        "at": "datetime", "actor": "str", "from": "str?", "to": "str?", "message": "str?", "meta": "dict?",
    },
    "change_request": {
        "projectId": "uuid", "title": "str", "description": "str", "impact": "str", "requestedBy": "str?",
        "decision": E("pending", "approved", "rejected", "deferred"), "decidedAt": "datetime?",
        "decisionNote": "str?", "requirementIds": "list",
    },
    "risk": {
        "projectId": "uuid", "title": "str", "probability": F("int", lo=1, hi=5), "impact": F("int", lo=1, hi=5),
        "owner": "str", "mitigation": "str", "status": E("open", "mitigating", "closed", "occurred"),
    },
    "issue": {
        "projectId": "uuid", "title": "str", "description": "str", "owner": "str",
        "status": E("open", "in_progress", "resolved"), "followUpDate": "date?", "resolution": "str?",
        "taskId": "uuid?",
    },
    "retrospective": {
        "projectId": "uuid?", "template": E("start_stop_continue", "went_well_improve", "four_ls"),
        "title": "str", "date": "date", "sections": "dict", "actions": "list",
    },
    "decision": {
        "projectId": "uuid?", "title": "str", "context": "str", "decision": "str", "consequences": "str",
        "date": "date",
    },
    "lesson": {"projectId": "uuid?", "text": "str", "tags": "list", "templateId": "str?"},
    "experiment": {
        "projectId": "uuid?", "title": "str", "hypothesis": "str", "startDate": "date", "endDate": "date",
        "measure": "str", "result": "str?", "outcome": Eo("pending", "validated", "invalidated", "inconclusive"),
        "followUp": "str?", "followUpTaskId": "uuid?",
    },
    "skill": {
        "name": "str", "category": "str", "description": "str", "level": F("int", lo=0, hi=5),
        "targetLevel": F("int", lo=0, hi=5), "targetDate": "date?", "status": E("active", "paused", "achieved"),
        "log": "list",
    },
    "learning_objective": {
        "title": "str", "outcome": "str", "status": E("not_started", "in_progress", "achieved", "dropped"),
        "skillIds": "list", "projectId": "uuid?", "targetDate": "date?", "criteria": "list", "resources": "list",
        "reflection": "str", "achievedAt": "datetime?", "taskIds": "list",
    },
    "quote": {
        "number": "str", "clientId": "uuid", "projectId": "uuid?", "currency": E(*CURRENCIES),
        "status": E("draft", "sent", "accepted", "declined", "invoiced"), "issueDate": "date", "validUntil": "date?",
        "lines": "list", "discountPercent": "percent", "taxRate": "percent", "taxLabel": "str", "notes": "str",
        "terms": "str",
        "paymentMethods": "list?", "attention": "dict?", "depositPercent": "percent", "depositInvoiceId": "uuid?",
        "invoiceId": "uuid?", "sentAt": "datetime?", "acceptedAt": "datetime?", "declinedAt": "datetime?",
    },
    "project_template": {
        "name": "str", "type": E(*PROJECT_TYPES), "description": "str", "phases": "list", "builtIn": "bool",
    },
    "invoice": {
        "clientId": "uuid", "projectId": "uuid?", "number": "str?", "currency": E(*CURRENCIES),
        "status": E(*INVOICE_STATUSES), "issueDate": "date?", "dueDate": "date?",
        "discountPercent": "percent", "taxRate": "percent", "taxLabel": "str", "notes": "str",
        "paymentInstructions": "str", "paymentMethods": "list?", "attention": "dict?", "receipts": "dict?",
        "issuerSnapshot": "dict?", "clientSnapshot": "dict?",
        "linesSnapshot": "list?", "totalsSnapshot": "dict?", "issuedAt": "datetime?", "voidedAt": "datetime?",
        "voidReason": "str?", "issueKey": "str?", "issuePending": "bool?",
        "projectTypeAtIssue": Eo(*PROJECT_TYPES),
    },
    "invoice_line": {
        "invoiceId": "uuid", "description": "str", "quantity": "signed_decimal", "unitRate": "decimal",
        "discountPercent": "percent", "order": "num", "sourceType": E("manual", "time", "milestone", "task", "expense"),
        "sourceIds": "list",
    },
    "payment": {
        "invoiceId": "uuid", "date": "date", "amount": "positive", "reference": "str", "paymentKey": "str",
    },
    "expense": {
        "date": "date", "amount": "positive", "currency": E(*CURRENCIES), "category": "str", "vendor": "str",
        "note": "str", "projectId": "uuid?", "clientId": "uuid?", "billable": "bool", "invoiceLineId": "uuid?",
    },
}

assert set(SCHEMAS) == set(ENTITY_TYPES), "schema registry must cover every EntityType"


def validate_fields(doc: dict, spec: dict, where: str = "") -> None:
    errors = []
    for key, raw_spec in spec.items():
        f = _spec(raw_spec)
        if key not in doc or doc[key] is None:
            if not f.optional:
                errors.append(f"{where}{key} is required")
            continue
        msg = _check(f.kind, f, doc[key])
        if msg:
            errors.append(f"{where}{key} {msg}")
    if errors:
        raise DocumentInvalid("; ".join(errors[:10]))


PHONE_RE = re.compile(r"[+0-9 ().\-/]{3,40}")


def _phone(value, where: str) -> None:
    """Phone-like text. Clients write the international form (+254712345678); older free-text numbers stay valid."""
    if value not in (None, "") and not (isinstance(value, str) and PHONE_RE.fullmatch(value)):
        raise DocumentInvalid(f"{where} must be a phone number like +254712345678")


def _payment_methods(doc: dict, where: str) -> None:
    value = doc.get("paymentMethods")
    if value is None:
        return
    if not isinstance(value, list) or len(value) > 20:
        raise DocumentInvalid(f"{where} must be a list of at most 20 payment methods")
    for i, m in enumerate(value):
        if not isinstance(m, dict):
            raise DocumentInvalid(f"{where}[{i}] must be an object")
        validate_fields(m, {"id": "str", "label": "str", "details": "str", "isDefault": "bool?"}, f"{where}[{i}].")
        if not m["label"].strip() or len(m["label"]) > 80 or len(m["details"]) > 2000:
            raise DocumentInvalid(f"{where}[{i}] needs a label (max 80) and details (max 2000 characters)")


def _objects(doc: dict, key: str) -> list:
    """A list field whose items must all be objects."""
    value = doc.get(key) or []
    for i, item in enumerate(value):
        if not isinstance(item, dict):
            raise DocumentInvalid(f"{key}[{i}] must be an object")
    return value


def _uuid_list(doc: dict, key: str) -> None:
    value = doc.get(key)
    if isinstance(value, list) and not all(_is_uuid(v) for v in value):
        raise DocumentInvalid(f"{key} must be an array of UUID strings")


def validate_document(entity: str, doc, record_id: str, workspace_id: str) -> None:
    if entity not in SCHEMAS:
        raise DocumentInvalid(f"unknown entity type {entity!r}")
    if not isinstance(doc, dict):
        raise DocumentInvalid("data must be an object")
    validate_fields(doc, BASE)
    if str(doc["id"]).lower() != str(record_id).lower():
        raise DocumentInvalid("data.id must equal op id")
    if str(doc["workspaceId"]).lower() != str(workspace_id).lower():
        raise DocumentInvalid("data.workspaceId must equal workspaceId")
    validate_fields(doc, SCHEMAS[entity])

    # Nested shapes that rules depend on.
    if entity == "workspace":
        validate_fields(doc["issuer"], ISSUER, "issuer.")
        _payment_methods(doc["issuer"], "issuer.paymentMethods")
        validate_fields(doc["settings"], WORKSPACE_SETTINGS, "settings.")
        if not re.fullmatch(r"[A-Za-z0-9]{1,12}", doc["issuer"]["invoicePrefix"]):
            raise DocumentInvalid("issuer.invoicePrefix must be 1-12 letters or digits")
    elif entity == "note":
        _uuid_list(doc, "linkedTaskIds")
        _uuid_list(doc, "attachmentIds")
    elif entity in ("invoice_line",):
        _uuid_list(doc, "sourceIds")
    elif entity == "change_request":
        _uuid_list(doc, "requirementIds")
    elif entity == "invoice":
        _payment_methods(doc, "paymentMethods")
        receipts = doc.get("receipts") or {}
        if len(receipts) > 500:
            raise DocumentInvalid("receipts has too many entries")
        for pid, r in receipts.items():
            if not _is_uuid(pid) or not isinstance(r, dict):
                raise DocumentInvalid("receipts must map payment ids to objects")
            validate_fields(r, {"receivedFrom": "str?", "project": "str?", "note": "str?"}, f"receipts[{pid}].")
            limits = {"receivedFrom": 200, "project": 200, "note": 1000}
            if any(len(r.get(k) or "") > n for k, n in limits.items()):
                raise DocumentInvalid(f"receipts[{pid}] text is too long")
        att = doc.get("attention")
        if att is not None:
            validate_fields(att, {"name": "str", "role": "str?", "phone": "str?", "email": "str?"}, "attention.")
            _phone(att.get("phone"), "attention.phone")
    elif entity == "quote":
        _payment_methods(doc, "paymentMethods")
        lines = _objects(doc, "lines")
        if len(lines) > 500:
            raise DocumentInvalid("lines has too many entries")
        for i, ln in enumerate(lines):
            validate_fields(ln, {"id": "str", "description": "str", "quantity": "signed_decimal", "unitRate": "decimal",
                                 "discountPercent": "percent"}, f"lines[{i}].")
        from billing.self_client import is_self_client  # local import: billing depends on sync
        if is_self_client(doc["workspaceId"], doc["clientId"]):
            raise DocumentInvalid("quotes can't be addressed to your own work (Me)")
    elif entity == "skill":
        for i, e in enumerate(_objects(doc, "log")):
            validate_fields(e, {
                "id": "str", "date": "date", "minutes": F("int", lo=0, hi=1440), "note": "str", "objectiveId": "uuid?",
                "levelFrom": F("int", optional=True, lo=0, hi=5), "levelTo": F("int", optional=True, lo=0, hi=5),
            }, f"log[{i}].")
    elif entity == "learning_objective":
        _uuid_list(doc, "skillIds")
        _uuid_list(doc, "taskIds")
        for i, c in enumerate(_objects(doc, "criteria")):
            validate_fields(c, {"id": "str", "text": "str", "done": "bool"}, f"criteria[{i}].")
        for i, r in enumerate(_objects(doc, "resources")):
            validate_fields(r, {"id": "str", "title": "str", "url": "str?", "done": "bool"}, f"resources[{i}].")
            # Links are opened on other devices: only the web, never javascript:/data: or file URLs.
            if r.get("url") and not re.fullmatch(r"https?://[^\s]+", r["url"], re.IGNORECASE):
                raise DocumentInvalid(f"resources[{i}].url must be an http(s) address")
    elif entity == "client":
        members = doc.get("members") or []
        for i, m in enumerate(members):
            if not isinstance(m, dict):
                raise DocumentInvalid(f"members[{i}] must be an object")
            validate_fields(m, {"id": "str", "name": "str", "role": "str?", "email": "str?", "phone": "str?"},
                            f"members[{i}].")
            _phone(m.get("phone"), f"members[{i}].phone")
        _phone(doc.get("phone"), "phone")
