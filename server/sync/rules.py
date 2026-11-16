"""Server-side entity rules applied to pushed ops (after schema validation)."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .models import SyncRecord


class RecordRejected(Exception):
    pass


@dataclass
class RuleContext:
    workspace: Any
    membership: Any
    user: Any
    entity: str
    record_id: str
    data: dict | None
    deleted: bool
    current: SyncRecord | None
    device_id: str | None = None
    # Free-form scratch space shared between a validator and its projector.
    extra: dict = field(default_factory=dict)


def live_record(workspace, entity: str, record_id) -> SyncRecord | None:
    if not record_id:
        return None
    return (SyncRecord.objects.filter(workspace=workspace, entity=entity, record_id=record_id, deleted=False)
            .first())


# ---------------------------------------------------------------- workspace

def rule_workspace(ctx: RuleContext) -> None:
    if str(ctx.record_id) != str(ctx.workspace.pk):
        raise RecordRejected("workspace record id must equal the workspaceId being synced")
    if ctx.deleted:
        raise RecordRejected("workspaces are deleted with DELETE /api/workspaces/{id}, not via sync")


def project_workspace(ctx: RuleContext, record: SyncRecord) -> None:
    name = (ctx.data or {}).get("name")
    if name and name != ctx.workspace.name:
        ctx.workspace.name = name[:200]
        ctx.workspace.save(update_fields=["name", "updated_at"])


# ---------------------------------------------------------------- project

def rule_project(ctx: RuleContext) -> None:
    if ctx.deleted:
        return
    if ctx.data["type"] == "personal" and ctx.data["billingEnabled"]:
        raise RecordRejected("personal projects cannot enable billing (billingEnabled must be false)")


# ---------------------------------------------------------------- project_template

def rule_project_template(ctx: RuleContext) -> None:
    if not ctx.deleted and ctx.data.get("builtIn"):
        raise RecordRejected("built-in templates are local-only and are not synced")


# ---------------------------------------------------------------- dependency

def _reachable(graph: dict[str, set[str]], start: str, target: str) -> bool:
    stack, seen = [start], set()
    while stack:
        node = stack.pop()
        if node == target:
            return True
        if node in seen:
            continue
        seen.add(node)
        stack.extend(graph.get(node, ()))
    return False


def rule_dependency(ctx: RuleContext) -> None:
    if ctx.deleted:
        return
    d = ctx.data
    pred_id, succ_id, project_id = d["predecessorId"].lower(), d["successorId"].lower(), d["projectId"].lower()
    if pred_id == succ_id:
        raise RecordRejected("a task cannot depend on itself")
    tasks = {
        str(r.record_id): r
        for r in SyncRecord.objects.filter(entity="task", record_id__in=[pred_id, succ_id], deleted=False)
    }
    for label, tid in (("predecessor", pred_id), ("successor", succ_id)):
        rec = tasks.get(tid)
        if rec is None or rec.workspace_id != ctx.workspace.pk:
            raise RecordRejected(f"{label} task does not exist in this workspace")
        if str(rec.data.get("projectId", "")).lower() != project_id:
            raise RecordRejected(f"{label} task belongs to a different project")

    graph: dict[str, set[str]] = defaultdict(set)
    existing = (SyncRecord.objects.filter(workspace=ctx.workspace, entity="dependency", deleted=False,
                                          data__projectId=d["projectId"])
                .exclude(record_id=ctx.record_id).values_list("data", flat=True))
    for dep in existing:
        if dep.get("deletedAt"):
            continue
        graph[str(dep.get("predecessorId", "")).lower()].add(str(dep.get("successorId", "")).lower())
    # Adding pred -> succ creates a cycle iff succ already reaches pred.
    if _reachable(graph, succ_id, pred_id):
        raise RecordRejected("dependency would create a cycle")


# ---------------------------------------------------------------- registry

Validator = Callable[[RuleContext], None]
Projector = Callable[[RuleContext, SyncRecord], None]


def registry() -> tuple[dict[str, list[Validator]], dict[str, list[Projector]]]:
    from billing import sync_hooks

    validators: dict[str, list[Validator]] = {
        "workspace": [rule_workspace],
        "project": [rule_project],
        "project_template": [rule_project_template],
        "dependency": [rule_dependency],
        "client": [sync_hooks.validate_client],
        "invoice": [sync_hooks.validate_invoice],
        "invoice_line": [sync_hooks.validate_invoice_line],
        "payment": [sync_hooks.validate_payment],
    }
    projectors: dict[str, list[Projector]] = {
        "workspace": [project_workspace],
        "client": [sync_hooks.project_client],
        "invoice": [sync_hooks.project_invoice],
        "invoice_line": [sync_hooks.project_invoice_line],
        "payment": [sync_hooks.project_payment],
    }
    return validators, projectors
