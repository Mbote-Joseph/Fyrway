"""Sync push/pull implementation (protocol v1, docs/architecture.md)."""

from __future__ import annotations

import json
import logging
import uuid
from datetime import UTC, datetime

from django.conf import settings
from django.db import IntegrityError, transaction

from workspaces.models import Role, Workspace

from .models import ENTITY_TYPES, AppliedOp, SyncRecord
from .rules import RecordRejected, RuleContext, registry
from .schemas import DocumentInvalid, validate_document

logger = logging.getLogger("fyrway.sync")


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def lock_workspace(workspace_id) -> Workspace:
    """Row-lock the workspace. All writes to a workspace's records happen under this lock so
    ``seq`` is assigned in commit order (a puller can never skip a lower, later-committed seq)."""
    return Workspace.objects.select_for_update().get(pk=workspace_id)


def write_record(workspace: Workspace, entity: str, record_id, data: dict | None, *, deleted: bool = False,
                 user=None, device_id=None, current: SyncRecord | None = None) -> SyncRecord:
    """Store a new version of a record. Caller must hold ``lock_workspace``."""
    if current is None:
        current = SyncRecord.objects.select_for_update().filter(entity=entity, record_id=record_id).first()
    workspace.sync_seq += 1
    workspace.save(update_fields=["sync_seq"])
    version = (current.version if current else 0) + 1
    if deleted:
        doc = {
            "id": str(record_id),
            "workspaceId": str(workspace.pk),
            "deletedAt": (data or {}).get("deletedAt") or now_iso(),
            "updatedAt": now_iso(),
        }
    else:
        doc = dict(data or {})
    doc["id"] = str(record_id)
    doc["workspaceId"] = str(workspace.pk)
    doc["version"] = version
    if current is None:
        return SyncRecord.objects.create(
            workspace=workspace, entity=entity, record_id=record_id, version=version, data=doc,
            deleted=deleted, seq=workspace.sync_seq, updated_by=user, device_id=device_id,
        )
    current.version = version
    current.data = doc
    current.deleted = deleted
    current.seq = workspace.sync_seq
    current.updated_by = user
    current.device_id = device_id
    current.save()
    return current


def _server_view(rec: SyncRecord | None) -> dict | None:
    if rec is None:
        return None
    return {"data": rec.data, "version": rec.version, "deleted": rec.deleted}


def _rejected(op_id, message: str) -> dict:
    return {"opId": str(op_id), "status": "rejected", "error": message}


def _parse_op(op) -> tuple[dict | None, str | None]:
    if not isinstance(op, dict):
        return None, "op must be an object"
    try:
        op_id = str(uuid.UUID(str(op.get("opId"))))
        rec_id = str(uuid.UUID(str(op.get("id"))))
    except ValueError:
        return None, "opId and id must be UUIDs"
    entity = op.get("entity")
    if entity not in ENTITY_TYPES:
        return {"opId": op_id}, f"unknown entity {entity!r}"
    base = op.get("baseVersion")
    if not isinstance(base, int) or isinstance(base, bool) or base < 0:
        return {"opId": op_id}, "baseVersion must be a non-negative integer"
    deleted = op.get("deleted", False)
    if not isinstance(deleted, bool):
        return {"opId": op_id}, "deleted must be a boolean"
    data = op.get("data")
    if not deleted and data is None:
        return {"opId": op_id}, "data is required unless deleted"
    if data is not None and len(json.dumps(data, separators=(",", ":"))) > settings.SYNC_MAX_RECORD_BYTES:
        return {"opId": op_id}, "record exceeds the maximum size"
    return {"opId": op_id, "id": rec_id, "entity": entity, "baseVersion": base, "deleted": deleted,
            "data": data}, None


def apply_op(membership, user, device_id, raw_op) -> dict:
    op, error = _parse_op(raw_op)
    if error:
        return _rejected((op or {}).get("opId", (raw_op or {}).get("opId") if isinstance(raw_op, dict) else None),
                         error)
    workspace_id = membership.workspace_id
    validators, projectors = registry()
    try:
        with transaction.atomic():
            workspace = lock_workspace(workspace_id)
            prior = AppliedOp.objects.filter(op_id=op["opId"]).first()
            if prior is not None:
                if prior.workspace_id != workspace.pk:
                    raise RecordRejected("opId was already used in another workspace")
                return {**prior.result, "status": "duplicate"}

            if not membership.has_role(Role.EDITOR):
                raise RecordRejected("forbidden: your role in this workspace is read-only (viewer)")

            current = SyncRecord.objects.select_for_update().filter(entity=op["entity"], record_id=op["id"]).first()
            if current is not None and current.workspace_id != workspace.pk:
                raise RecordRejected("record id belongs to another workspace")

            if not op["deleted"]:
                validate_document(op["entity"], op["data"], op["id"], str(workspace.pk))
            elif isinstance(op["data"], dict) and (
                    str(op["data"].get("id", op["id"])).lower() != op["id"]
                    or str(op["data"].get("workspaceId", workspace.pk)).lower() != str(workspace.pk)):
                raise RecordRejected("tombstone data.id/workspaceId must match the op")

            current_version = current.version if current else 0
            if op["baseVersion"] != current_version:
                return {"opId": op["opId"], "status": "conflict", "version": current_version,
                        "server": _server_view(current), "error": "baseVersion does not match server version"}

            ctx = RuleContext(workspace=workspace, membership=membership, user=user, entity=op["entity"],
                              record_id=op["id"], data=op["data"], deleted=op["deleted"], current=current,
                              device_id=device_id)
            for rule in validators.get(op["entity"], ()):
                rule(ctx)

            record = write_record(workspace, op["entity"], op["id"], ctx.data, deleted=op["deleted"], user=user,
                                  device_id=device_id, current=current)
            for projector in projectors.get(op["entity"], ()):
                projector(ctx, record)

            result = {"opId": op["opId"], "status": "applied", "version": record.version}
            if ctx.extra.get("server_adjusted"):
                # The server merged authoritative fields into the document: hand it back.
                result["server"] = _server_view(record)
            AppliedOp.objects.create(op_id=op["opId"], workspace=workspace, user=user, device_id=device_id,
                                     entity=op["entity"], record_id=op["id"], result=result)
            return result
    except (RecordRejected, DocumentInvalid) as exc:
        return _rejected(op["opId"], str(exc))
    except IntegrityError:
        logger.warning("push op integrity error entity=%s", op["entity"])
        return _rejected(op["opId"], "write rejected by a database constraint")


def push(membership, user, device_id, ops: list) -> dict:
    results = [apply_op(membership, user, device_id, op) for op in ops]
    cursor = Workspace.objects.values_list("sync_seq", flat=True).get(pk=membership.workspace_id)
    counts: dict[str, int] = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    logger.info("push workspace=%s ops=%d %s", membership.workspace_id, len(ops), counts)
    return {"results": results, "cursor": cursor}


def pull(membership, cursor: int, limit: int) -> dict:
    workspace = Workspace.objects.get(pk=membership.workspace_id)
    reset = cursor > workspace.sync_seq or (0 < cursor < workspace.tombstones_purged_seq)
    rows = list(SyncRecord.objects.filter(workspace=workspace, seq__gt=cursor).order_by("seq")[: limit + 1])
    more = len(rows) > limit
    rows = rows[:limit]
    return {
        "records": [r.as_pull() for r in rows],
        "cursor": rows[-1].seq if rows else cursor,
        "more": more,
        "resetRequired": reset,
    }
