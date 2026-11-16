"""Workspace data export (portable JSON). Used by the sync endpoint and the export job."""

from __future__ import annotations

from django.utils import timezone

EXPORT_FORMAT = "fyrway-export"
EXPORT_VERSION = 1


def build_export(workspace_id) -> dict:
    from attachments.models import StoredFile
    from billing.models import InvoiceAudit
    from sync.models import SyncRecord
    from workspaces.models import Membership, Workspace

    ws = Workspace.objects.get(pk=workspace_id)
    records = [
        {"entity": r.entity, "id": str(r.record_id), "version": r.version, "deleted": r.deleted, "data": r.data}
        for r in SyncRecord.objects.filter(workspace=ws).order_by("entity", "seq").iterator()
    ]
    members = [{"userId": str(m.user_id), "email": m.user.email, "role": m.role}
               for m in Membership.objects.filter(workspace=ws).select_related("user")]
    audit = [{"invoiceId": str(a.invoice_id), "action": a.action, "at": a.at.isoformat(), "details": a.details}
             for a in InvoiceAudit.objects.filter(workspace=ws).order_by("at", "id")]
    files = [{"id": str(f.id), "filename": f.filename, "mime": f.mime, "size": f.size, "sha256": f.sha256}
             for f in StoredFile.objects.filter(workspace=ws, deleted=False)]
    return {
        "format": EXPORT_FORMAT,
        "formatVersion": EXPORT_VERSION,
        "exportedAt": timezone.now().isoformat(),
        "workspace": {"id": str(ws.pk), "name": ws.name, "cursor": ws.sync_seq},
        "members": members,
        "records": records,
        "invoiceAudit": audit,
        "attachments": files,
    }
