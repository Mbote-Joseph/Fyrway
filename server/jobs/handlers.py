from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.db.models import Max
from django.utils import timezone

from .queue import register


@register("mark_overdue")
def mark_overdue(job):
    from billing.services import flag_overdue

    return {"flagged": flag_overdue()}


@register("purge_tombstones")
def purge_tombstones(job):
    from accounts.models import AuthToken
    from sync.models import AppliedOp, SyncRecord
    from workspaces.models import Workspace

    cutoff = timezone.now() - timedelta(days=settings.TOMBSTONE_RETENTION_DAYS)
    purged = 0
    stale = (SyncRecord.objects.filter(deleted=True, updated_at__lt=cutoff)
             .values("workspace_id").annotate(max_seq=Max("seq")))
    for row in stale:
        with transaction.atomic():
            ws = Workspace.objects.select_for_update().get(pk=row["workspace_id"])
            n, _ = SyncRecord.objects.filter(workspace=ws, deleted=True, updated_at__lt=cutoff).delete()
            purged += n
            if row["max_seq"] > ws.tombstones_purged_seq:
                ws.tombstones_purged_seq = row["max_seq"]
                ws.save(update_fields=["tombstones_purged_seq"])
    ops, _ = AppliedOp.objects.filter(created_at__lt=cutoff).delete()
    tokens, _ = AuthToken.objects.filter(expires_at__lt=cutoff).delete()
    return {"tombstones": purged, "appliedOps": ops, "expiredTokens": tokens}


@register("build_export")
def build_export(job):
    from core.export import build_export as build
    from workspaces.models import Membership

    ws_id = job.payload["workspaceId"]
    if not Membership.objects.filter(workspace_id=ws_id, user_id=job.created_by_id, role="owner").exists():
        raise PermissionError("requester is no longer the workspace owner")
    bundle = build(ws_id)
    out = Path(settings.MEDIA_ROOT) / "exports" / str(ws_id) / f"export-{job.pk}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(bundle, default=str), encoding="utf-8")
    out.chmod(0o640)
    return {"path": str(out.relative_to(settings.MEDIA_ROOT)), "bytes": out.stat().st_size}
