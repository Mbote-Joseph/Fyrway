"""Flow metrics from synced records — a server port of the client's ``computeFlowMetrics``
(client/src/app/core/domain/flow.ts; definitions in docs/metrics.md).

Ported metrics (same names/shapes): ``window``, ``wip``, ``throughput``, ``leadTime``,
``cycleTime`` (+ ``excludedTaskIds``), ``agingWip``, ``reopened``. Blocked time and
planned-vs-unplanned stay client-only to keep the server report simple.

- Window: ``from`` = start of that local day, ``to`` inclusive through the end of that local
  day (workspace timezone) → ``[from, to)``.
- Current WIP: non-deleted, non-archived tasks in ``in_progress``/``in_review`` now.
- Throughput: tasks that are ``done`` now whose **last** transition to done is in the window.
- Lead time: ``createdAt`` → last done; cycle time: **first** entry to in_progress → last done
  (tasks that never entered in_progress are excluded and listed). Days, 1 decimal.
- Stats: count, average, median, p85 (nearest rank). Fallbacks: ``startedAt`` / ``completedAt``.
"""

from __future__ import annotations

import math
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.utils import timezone

from sync.models import SyncRecord

DAY = 86400.0
WIP_STATUSES = ("in_progress", "in_review")


def round1(x: float) -> float:
    """JavaScript ``Math.round(x * 10) / 10`` (half rounds toward +∞)."""
    return math.floor(x * 10 + 0.5) / 10


def _ms(value) -> float | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=ZoneInfo("UTC"))
    return parsed.timestamp()


def _stats(items: list[tuple[str, float]]) -> dict:
    ordered = sorted(items, key=lambda x: (x[1], x[0]))
    n = len(ordered)
    if not n:
        return {"count": 0, "averageDays": None, "medianDays": None, "p85Days": None, "items": [], "taskIds": []}
    vals = [d for _, d in ordered]
    med = vals[(n - 1) // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2
    return {
        "count": n,
        "averageDays": round1(sum(vals) / n),
        "medianDays": round1(med),
        "p85Days": round1(vals[math.ceil(0.85 * n) - 1]),
        "items": [{"taskId": t, "days": d} for t, d in ordered],
        "taskIds": [t for t, _ in ordered],
    }


def _workspace_settings(workspace) -> dict:
    rec = SyncRecord.objects.filter(entity="workspace", record_id=workspace.pk).first()
    return ((rec.data if rec else {}) or {}).get("settings") or {}


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def flow_report(workspace, start: date, end: date, now: datetime | None = None) -> dict:
    settings = _workspace_settings(workspace)
    tz = _zone(settings.get("timezone"))
    threshold = settings.get("agingThresholdDays", 7) or 7
    lo = datetime.combine(start, time.min, tz).timestamp()
    hi = datetime.combine(end + timedelta(days=1), time.min, tz).timestamp()
    now_s = (now or timezone.now()).timestamp()

    def in_window(t: float) -> bool:
        return lo <= t < hi

    tasks = {}
    for rec in SyncRecord.objects.filter(workspace=workspace, entity="task", deleted=False).only("record_id", "data"):
        if not rec.data.get("deletedAt"):
            tasks[str(rec.record_id)] = rec.data

    events = []
    for rec in SyncRecord.objects.filter(workspace=workspace, entity="event", deleted=False,
                                         data__entityType="task", data__type="status_changed").only("data"):
        d = rec.data
        at = _ms(d.get("at"))
        tid = str(d.get("entityId", "")).lower()
        if at is not None and tid in tasks and not d.get("deletedAt"):
            events.append((at, tid, d.get("from"), d.get("to")))
    events.sort()

    first_ip: dict[str, float] = {}
    last_done: dict[str, float] = {}
    reopened: set[str] = set()
    for at, tid, frm, to in events:
        if to == "in_progress" and tid not in first_ip:
            first_ip[tid] = at
        if to == "done":
            last_done[tid] = at
        if frm == "done" and to != "done" and in_window(at):
            reopened.add(tid)
    for tid, t in tasks.items():
        if tid not in first_ip and _ms(t.get("startedAt")) is not None:
            first_ip[tid] = _ms(t["startedAt"])
        if t.get("status") == "done" and tid not in last_done and _ms(t.get("completedAt")) is not None:
            last_done[tid] = _ms(t["completedAt"])

    wip = [tid for tid, t in tasks.items() if not t.get("archivedAt") and t.get("status") in WIP_STATUSES]
    done = [tid for tid, t in tasks.items() if t.get("status") == "done" and tid in last_done
            and in_window(last_done[tid])]
    window_days = max(1.0, (hi - lo) / DAY)

    lead = [(tid, round1((last_done[tid] - (_ms(tasks[tid].get("createdAt")) or last_done[tid])) / DAY))
            for tid in done]
    cycle, excluded = [], []
    for tid in done:
        s = first_ip.get(tid)
        if s is None or s > last_done[tid]:
            excluded.append(tid)
        else:
            cycle.append((tid, round1((last_done[tid] - s) / DAY)))

    aging = sorted(
        ({"taskId": tid, "ageDays": round1((now_s - first_ip[tid]) / DAY)} for tid in wip if tid in first_ip),
        key=lambda x: (-x["ageDays"], x["taskId"]),
    )
    for item in aging:
        item["aging"] = item["ageDays"] > threshold

    return {
        "workspaceId": str(workspace.pk),
        "timezone": str(tz),
        "window": {"from": datetime.fromtimestamp(lo, ZoneInfo("UTC")).isoformat().replace("+00:00", "Z"),
                   "to": datetime.fromtimestamp(hi, ZoneInfo("UTC")).isoformat().replace("+00:00", "Z"),
                   "days": round1(window_days)},
        "wip": {"count": len(wip),
                "byStatus": {s: sum(1 for tid in wip if tasks[tid]["status"] == s) for s in WIP_STATUSES},
                "taskIds": wip},
        "throughput": {"count": len(done), "perWeek": round1(len(done) / (window_days / 7)), "taskIds": done},
        "leadTime": _stats(lead),
        "cycleTime": {**_stats(cycle), "excludedTaskIds": excluded},
        "agingWip": {"thresholdDays": threshold, "items": aging,
                     "agingTaskIds": [x["taskId"] for x in aging if x["aging"]],
                     "taskIds": [x["taskId"] for x in aging]},
        "reopened": {"count": len(reopened), "taskIds": [tid for tid in tasks if tid in reopened]},
        "definitions": "docs/metrics.md",
    }
