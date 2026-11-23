"""Durable job queue in the database (PostgreSQL or MySQL/MariaDB; no Redis)."""

from __future__ import annotations

import logging
import os
import random
import socket
from collections.abc import Callable
from datetime import timedelta

from django.db import IntegrityError, connection, transaction
from django.utils import timezone

from .models import Job, JobStatus

logger = logging.getLogger("fyrway.jobs")

HANDLERS: dict[str, Callable[[Job], dict | None]] = {}
LOCK_TIMEOUT = timedelta(minutes=15)
BASE_BACKOFF_SECONDS = 10
MAX_BACKOFF_SECONDS = 3600


def register(kind: str):
    def decorator(fn):
        HANDLERS[kind] = fn
        return fn
    return decorator


def enqueue(kind: str, payload: dict | None = None, *, run_after=None, max_attempts: int = 5,
            dedupe_key: str | None = None, workspace=None, created_by=None) -> Job:
    if kind not in HANDLERS:
        raise ValueError(f"unknown job kind {kind!r}")
    fields = {"kind": kind, "payload": payload or {}, "run_after": run_after or timezone.now(),
              "max_attempts": max_attempts, "workspace": workspace, "created_by": created_by}
    if dedupe_key:
        try:
            with transaction.atomic():
                job, _ = Job.objects.get_or_create(dedupe_key=dedupe_key, defaults=fields)
        except IntegrityError:
            job = Job.objects.get(dedupe_key=dedupe_key)
        return job
    return Job.objects.create(**fields)


def backoff(attempts: int) -> timedelta:
    seconds = min(MAX_BACKOFF_SECONDS, BASE_BACKOFF_SECONDS * (2 ** max(0, attempts - 1)))
    return timedelta(seconds=seconds * random.uniform(0.8, 1.2))


def worker_id() -> str:
    return f"{socket.gethostname()}:{os.getpid()}"[:100]


def claim(worker: str | None = None) -> Job | None:
    now = timezone.now()
    skip = connection.features.has_select_for_update_skip_locked  # False on MariaDB < 10.6
    with transaction.atomic():
        job = (Job.objects.select_for_update(skip_locked=skip)
               .filter(status=JobStatus.QUEUED, run_after__lte=now)
               .order_by("run_after", "id").first())
        if job is None:
            # Reclaim jobs whose worker died mid-run.
            job = (Job.objects.select_for_update(skip_locked=skip)
                   .filter(status=JobStatus.RUNNING, locked_at__lt=now - LOCK_TIMEOUT)
                   .order_by("locked_at", "id").first())
        if job is None:
            return None
        job.status = JobStatus.RUNNING
        job.attempts += 1
        job.locked_at = now
        job.locked_by = worker or worker_id()
        job.save(update_fields=["status", "attempts", "locked_at", "locked_by", "updated_at"])
        return job


def execute(job: Job) -> Job:
    handler = HANDLERS.get(job.kind)
    try:
        if handler is None:
            raise LookupError(f"no handler for {job.kind}")
        result = handler(job)
    except Exception as exc:
        job.last_error = f"{type(exc).__name__}: {exc}"[:2000]
        job.locked_at = None
        job.locked_by = ""
        if job.attempts >= job.max_attempts:
            job.status = JobStatus.DEAD
            job.finished_at = timezone.now()
            logger.error("job dead id=%s kind=%s attempts=%d", job.pk, job.kind, job.attempts)
        else:
            job.status = JobStatus.QUEUED
            job.run_after = timezone.now() + backoff(job.attempts)
            logger.warning("job failed id=%s kind=%s attempt=%d; retrying", job.pk, job.kind, job.attempts)
        job.save()
        return job
    job.status = JobStatus.SUCCEEDED
    job.result = result
    job.last_error = ""
    job.locked_at = None
    job.finished_at = timezone.now()
    job.save()
    logger.info("job ok id=%s kind=%s", job.pk, job.kind)
    return job


def run_once(worker: str | None = None) -> Job | None:
    job = claim(worker)
    return execute(job) if job else None


def schedule_periodic(now=None) -> None:
    """Idempotently enqueue the daily maintenance jobs (per UTC day) and due plans and backups."""
    now = now or timezone.now()
    day = now.date().isoformat()
    enqueue("mark_overdue", {}, dedupe_key=f"mark_overdue:{day}")
    enqueue("purge_tombstones", {}, dedupe_key=f"purge_tombstones:{day}")
    from automation.schedule import enqueue_due

    enqueue_due(now)
