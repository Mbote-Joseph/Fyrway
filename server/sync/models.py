from __future__ import annotations

from django.conf import settings
from django.db import models

ENTITY_TYPES = [
    "workspace", "client", "project", "wbs_node", "task", "dependency", "inbox_item",
    "requirement", "trace_link", "import_source", "baseline", "note", "attachment",
    "reminder", "time_entry", "event", "change_request", "risk", "issue", "retrospective",
    "decision", "lesson", "experiment", "skill", "learning_objective", "project_template", "quote", "invoice",
    "invoice_line", "payment", "expense",
]
ENTITY_CHOICES = [(e, e) for e in ENTITY_TYPES]


class SyncRecord(models.Model):
    """Latest server state of one client record (camelCase document in ``data``)."""

    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="records")
    entity = models.CharField(max_length=32, choices=ENTITY_CHOICES)
    record_id = models.UUIDField()
    version = models.PositiveIntegerField()
    data = models.JSONField()
    deleted = models.BooleanField(default=False)
    # Workspace-scoped sequence; strictly increasing in commit order (see Workspace.sync_seq).
    seq = models.BigIntegerField()
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                   related_name="+")
    device_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            # UUIDs are global: an id can never be claimed by a second workspace.
            models.UniqueConstraint(fields=["entity", "record_id"], name="syncrecord_entity_id_unique"),
            models.UniqueConstraint(fields=["workspace", "seq"], name="syncrecord_ws_seq_unique"),
            models.CheckConstraint(condition=models.Q(entity__in=ENTITY_TYPES), name="syncrecord_entity_valid"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="syncrecord_version_positive"),
        ]
        indexes = [
            models.Index(fields=["workspace", "entity", "deleted"], name="syncrecord_ws_entity_idx"),
            models.Index(fields=["deleted", "updated_at"], name="syncrecord_tombstone_idx"),
        ]

    def as_pull(self) -> dict:
        return {
            "entity": self.entity,
            "id": str(self.record_id),
            "workspaceId": str(self.workspace_id),
            "version": self.version,
            "deleted": self.deleted,
            "data": self.data,
            "seq": self.seq,
        }


class AppliedOp(models.Model):
    """Idempotency ledger for applied push ops (retries return the stored result)."""

    op_id = models.UUIDField(primary_key=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="applied_ops")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    device_id = models.UUIDField(null=True, blank=True)
    entity = models.CharField(max_length=32)
    record_id = models.UUIDField()
    result = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
