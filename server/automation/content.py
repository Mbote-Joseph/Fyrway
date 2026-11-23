"""What gets sent: the day's plan and the workspace backup."""

from __future__ import annotations

import gzip
import json
import re
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal

from django.utils import timezone

from sync.models import SyncRecord

#: Same format the app exports and restores (client ``data-export.service.ts``).
BACKUP_FORMAT = "fyrway-backup"
BACKUP_VERSION = 1
#: Larger backups are compressed so they fit in an email.
GZIP_ABOVE = 8 * 1024 * 1024

_CLOSED = ("done", "cancelled")


def salutation(hour: int, named: bool = True) -> str:
    """05–11 morning, 12–16 afternoon, 17–21 evening, otherwise Hello / Hi there."""
    if 5 <= hour < 12:
        return "Good morning"
    if 12 <= hour < 17:
        return "Good afternoon"
    if 17 <= hour < 22:
        return "Good evening"
    return "Hello" if named else "Hi there"


def live(workspace_id, *entities: str) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {e: [] for e in entities}
    rows = SyncRecord.objects.filter(workspace_id=workspace_id, entity__in=entities, deleted=False)
    for entity, data in rows.values_list("entity", "data").iterator():
        if isinstance(data, dict) and not data.get("deletedAt"):
            out[entity].append(data)
    return out


def _name(client: dict) -> str:
    return re.sub(r"^[~\s]+", "", client.get("name") or "").strip() or "Client"


def uninvoiced(recs: dict[str, list[dict]]) -> list[tuple[str, list[dict]]]:
    """Finished billable client work on no live invoice: ``[(client name, tasks)]``, longest waiting first."""
    clients = {c["id"]: c for c in recs["client"]}
    projects = {p["id"]: p for p in recs["project"]}
    invoices = {i["id"] for i in recs["invoice"] if i.get("status") != "void"}
    active_lines = {ln["id"] for ln in recs["invoice_line"] if ln.get("invoiceId") in invoices}
    by_time = {e.get("taskId") for e in recs["time_entry"] if e.get("invoiceLineId") in active_lines}
    groups: dict[str, list[dict]] = defaultdict(list)
    for t in recs["task"]:
        client, project = clients.get(t.get("clientId") or ""), projects.get(t.get("projectId") or "")
        if t.get("status") != "done" or not t.get("billable") or t.get("archivedAt"):
            continue
        if not client or client.get("kind") == "self":
            continue
        if not project or project.get("type") == "personal" or not project.get("billingEnabled"):
            continue
        if t.get("invoiceLineId") in active_lines or t["id"] in by_time:
            continue
        groups[client["id"]].append(t)

    def oldest(item):
        return min((t.get("completedAt") or t.get("updatedAt") or "") for t in item[1])

    return [(_name(clients[cid]), tasks) for cid, tasks in sorted(groups.items(), key=oldest)]


def _clip(text: str, n: int) -> str:
    flat = " ".join((text or "").split())
    return flat if len(flat) <= n else flat[: n - 1] + "…"


def _section(title: str, items: list[str], limit: int) -> str:
    if not items:
        return ""
    more = f"\n… and {len(items) - limit} more" if len(items) > limit else ""
    return f"*{title} ({len(items)})*\n" + "\n".join(items[:limit]) + more


def _owed(workspace_id) -> list[str]:
    from billing.models import Invoice

    totals: dict[str, Decimal] = defaultdict(Decimal)
    rows = Invoice.objects.filter(workspace_id=workspace_id, deleted=False, status__in=["issued", "partially_paid"])
    for currency, balance in rows.values_list("currency", "balance"):
        totals[currency] += balance
    return [f"{c} {v:,.2f}" for c, v in sorted(totals.items()) if v > 0]


def _day(d: date) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def digest(workspace_id, local_now: datetime, name: str) -> tuple[str, str] | None:
    """``(subject, text)`` of the plan for today, or None when there is nothing to act on."""
    recs = live(workspace_id, "task", "project", "client", "invoice", "invoice_line", "time_entry")
    today = local_now.date().isoformat()
    projects = {p["id"]: p for p in recs["project"]}
    clients = {c["id"]: c for c in recs["client"]}

    def is_open(t: dict) -> bool:
        p = projects.get(t.get("projectId") or "")
        return (t.get("status") not in _CLOSED and not t.get("archivedAt") and p is not None
                and not p.get("archivedAt") and p.get("status") != "archived")

    def line(t: dict) -> str:
        c = clients.get(t.get("clientId") or "")
        who = f" ({_clip(_name(c), 30)})" if c and c.get("kind") != "self" else ""
        return f"• {_clip(t.get('title', ''), 80)}{who}"

    tasks = sorted((t for t in recs["task"] if is_open(t)), key=lambda t: (t.get("dueDate") or "9", t.get("title", "")))
    overdue = [line(t) for t in tasks if t.get("dueDate") and t["dueDate"] < today]
    due = [line(t) for t in tasks if t.get("dueDate") == today]
    doing = [line(t) for t in tasks if t.get("status") == "in_progress" and not (t.get("dueDate") or "9") <= today]
    blocked = sum(1 for t in tasks if t.get("blocked"))
    waiting = uninvoiced(recs)
    count = sum(len(ts) for _, ts in waiting)
    if not (overdue or due or doing or waiting):
        return None
    owed = _owed(workspace_id)
    greeting = salutation(local_now.hour, named=bool(name))
    parts = [
        f"{greeting}{' ' + name if name else ''}, your Fyrway plan for {_day(local_now.date())}:",
        _section("Overdue", overdue, 8),
        _section("Due today", due, 8),
        _section("In progress", doing, 5),
        f"{blocked} {'task' if blocked == 1 else 'tasks'} blocked" if blocked else "",
    ]
    if waiting:
        rows = [f"• {_clip(n, 40)}: {len(ts)} {'task' if len(ts) == 1 else 'tasks'}" for n, ts in waiting]
        more = f"\n… and {len(rows) - 8} more" if len(rows) > 8 else ""
        parts.append(f"*Not invoiced ({count})*\n" + "\n".join(rows[:8]) + more)
    if owed:
        parts.append("Owed to you: " + ", ".join(owed))
    return f"Your Fyrway plan for {_day(local_now.date())}", "\n\n".join(p for p in parts if p)


def backup(workspace, now: datetime | None = None) -> dict:
    """Every record of the workspace (Trash included) in the app's own restore format."""
    records: dict[str, list[dict]] = defaultdict(list)
    for r in SyncRecord.objects.filter(workspace=workspace).order_by("entity", "seq").iterator():
        if not isinstance(r.data, dict) or not r.data.get("id") or not r.data.get("updatedAt"):
            continue
        doc = {**r.data, "version": r.version}
        if r.deleted and not doc.get("deletedAt"):
            doc["deletedAt"] = r.updated_at.isoformat().replace("+00:00", "Z")
        records[r.entity].append(doc)
    return {
        "format": BACKUP_FORMAT, "version": BACKUP_VERSION, "appVersion": "server",
        "exportedAt": (now or timezone.now()).isoformat().replace("+00:00", "Z"),
        "workspaceId": str(workspace.pk), "workspaceName": workspace.name, "records": records,
    }


def backup_file(workspace, local_now: datetime, *, compress_above: int = GZIP_ABOVE) -> tuple[str, bytes, str]:
    data = json.dumps(backup(workspace, local_now), default=str, ensure_ascii=False, separators=(",", ":")).encode()
    name = f"fyrway-backup-{local_now:%Y-%m-%d}.json"
    if len(data) > compress_above:
        return f"{name}.gz", gzip.compress(data), "application/gzip"
    return name, data, "application/json"
