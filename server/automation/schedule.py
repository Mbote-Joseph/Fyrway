"""Queues due plans and backups. Called by the worker (cron `run_worker --once` is enough)."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from jobs.models import Job, JobStatus
from jobs.queue import enqueue
from sync.models import SyncRecord

from . import settings_doc
from .handlers import BACKUP, DIGEST

logger = logging.getLogger("fyrway.automation")

#: A plan that is later than this (the worker was down) is skipped rather than sent at an odd hour.
DIGEST_GRACE = timedelta(hours=3)


def enqueue_due(now: datetime) -> int:
    n = 0
    rows = (SyncRecord.objects.filter(entity="workspace", deleted=False, workspace__is_demo=False)
            .select_related("workspace"))
    for rec in rows.iterator():
        try:
            n += _for(rec, now)
        except Exception:
            logger.exception("automation schedule failed workspace=%s", rec.workspace_id)
    return n


def _for(rec: SyncRecord, now: datetime) -> int:
    cfg = settings_doc.read(rec.data)
    if not (cfg.digest_channels or cfg.backup_channels):
        return 0
    local = cfg.local(now)
    day = local.date()
    n = 0
    start = datetime.combine(day, cfg.digest_time, tzinfo=cfg.tz)
    if cfg.digest_today(day) and start <= local < start + DIGEST_GRACE:
        for channel in cfg.digest_channels:
            n += _enqueue(DIGEST, rec, channel, day)
    if local >= datetime.combine(day, cfg.backup_time, tzinfo=cfg.tz):
        for channel in cfg.backup_channels:
            if cfg.backup_frequency == "weekly" and _sent_since(rec.workspace_id, channel, now - timedelta(days=6.5)):
                continue
            n += _enqueue(BACKUP, rec, channel, day)
    return n


def _enqueue(kind: str, rec: SyncRecord, channel: str, day) -> int:
    key = f"{kind}:{rec.workspace_id}:{channel}:{day.isoformat()}"
    if Job.objects.filter(dedupe_key=key).exists():
        return 0
    enqueue(kind, {"workspaceId": str(rec.workspace_id), "channel": channel}, dedupe_key=key,
            workspace=rec.workspace, max_attempts=4)
    return 1


def backup_jobs(workspace_id):
    return Job.objects.filter(workspace_id=workspace_id, kind=BACKUP)


def _sent_since(workspace_id, channel: str, since: datetime) -> bool:
    done = backup_jobs(workspace_id).filter(status=JobStatus.SUCCEEDED, finished_at__gte=since)
    return any((j.result or {}).get("sent") and j.payload.get("channel") == channel for j in done)
