from datetime import timedelta

import pytest
from django.core.management import call_command
from django.utils import timezone

from jobs import queue
from jobs.models import Job, JobStatus
from sync.models import SyncRecord
from tests import docs

pytestmark = pytest.mark.django_db

CALLS = {"n": 0}


@queue.register("test_flaky")
def flaky(job):
    CALLS["n"] += 1
    if CALLS["n"] < 3:
        raise RuntimeError("transient failure")
    return {"ok": True}


@queue.register("test_broken")
def broken(job):
    raise ValueError("always broken")


def _make_runnable(job):
    Job.objects.filter(pk=job.pk).update(run_after=timezone.now() - timedelta(seconds=1))


def test_retry_with_backoff_then_success():
    CALLS["n"] = 0
    job = queue.enqueue("test_flaky", {}, max_attempts=5)
    before = timezone.now()
    queue.run_once()
    job.refresh_from_db()
    assert job.status == JobStatus.QUEUED and job.attempts == 1 and "transient" in job.last_error
    assert job.run_after > before + timedelta(seconds=7)  # 10s ±20% jitter
    assert queue.run_once() is None  # not yet due
    _make_runnable(job)
    queue.run_once()
    job.refresh_from_db()
    assert job.attempts == 2 and job.run_after > timezone.now() + timedelta(seconds=15)  # doubled
    _make_runnable(job)
    queue.run_once()
    job.refresh_from_db()
    assert job.status == JobStatus.SUCCEEDED and job.result == {"ok": True} and job.attempts == 3


def test_dead_after_max_attempts():
    job = queue.enqueue("test_broken", {}, max_attempts=2)
    queue.run_once()
    _make_runnable(job)
    queue.run_once()
    job.refresh_from_db()
    assert job.status == JobStatus.DEAD and job.attempts == 2 and job.finished_at
    _make_runnable(job)
    assert queue.run_once() is None


def test_backoff_is_capped():
    assert queue.backoff(30) <= timedelta(seconds=queue.MAX_BACKOFF_SECONDS * 1.2)


def test_stale_running_job_is_reclaimed():
    job = queue.enqueue("test_broken", {}, max_attempts=3)
    claimed = queue.claim("dead-worker")
    assert claimed.pk == job.pk
    assert queue.claim("other") is None
    Job.objects.filter(pk=job.pk).update(locked_at=timezone.now() - queue.LOCK_TIMEOUT - timedelta(seconds=1))
    assert queue.claim("other").pk == job.pk


def test_unknown_kind_rejected_and_dedupe():
    with pytest.raises(ValueError):
        queue.enqueue("nope")
    a = queue.enqueue("mark_overdue", dedupe_key="mark_overdue:2026-11-16")
    b = queue.enqueue("mark_overdue", dedupe_key="mark_overdue:2026-11-16")
    assert a.pk == b.pk


def test_run_worker_command_processes_scheduled_jobs(capsys):
    call_command("run_worker", "--once")
    kinds = set(Job.objects.values_list("kind", flat=True))
    assert {"mark_overdue", "purge_tombstones"} <= kinds
    assert set(Job.objects.values_list("status", flat=True)) == {JobStatus.SUCCEEDED}
    assert "processed 2 job(s)" in capsys.readouterr().out


def test_purge_tombstones_older_than_retention(owner, workspace):
    keep, old = docs.note_doc(workspace.pk), docs.note_doc(workspace.pk)
    owner.push_ok(workspace.pk, docs.op("note", keep), docs.op("note", old))
    owner.push_ok(workspace.pk, docs.op("note", None, base_version=1, deleted=True, rec_id=old["id"]),
                  docs.op("note", None, base_version=1, deleted=True, rec_id=keep["id"]))
    SyncRecord.objects.filter(record_id=old["id"]).update(updated_at=timezone.now() - timedelta(days=91))
    old_seq = SyncRecord.objects.get(record_id=old["id"]).seq
    job = queue.enqueue("purge_tombstones")
    queue.run_once()
    job.refresh_from_db()
    assert job.result["tombstones"] == 1
    assert not SyncRecord.objects.filter(record_id=old["id"]).exists()
    assert SyncRecord.objects.filter(record_id=keep["id"], deleted=True).exists()
    workspace.refresh_from_db()
    assert workspace.tombstones_purged_seq == old_seq
    # A device that last synced before the purge horizon is told to reset.
    assert owner.pull(workspace.pk, cursor=1)["resetRequired"] is True


def test_export_job_and_signed_download(owner, workspace):
    resp = owner.post(f"/api/workspaces/{workspace.pk}/export")
    assert resp.status_code == 202
    job_id = resp.json()["jobId"]
    queue.run_once()
    status = owner.get(f"/api/jobs/{job_id}").json()
    assert status["status"] == "succeeded" and status["downloadUrl"]
    from rest_framework.test import APIClient

    dl = APIClient().get(status["downloadUrl"].replace("http://testserver", ""))
    assert dl.status_code == 200
    import json

    bundle = json.loads(b"".join(dl.streaming_content))
    assert bundle["format"] == "fyrway-export" and bundle["workspace"]["id"] == str(workspace.pk)
