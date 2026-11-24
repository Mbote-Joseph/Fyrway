import gzip
import io
import json
import urllib.error
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from django.core import mail
from django.utils import timezone

from automation import channels, content, schedule, settings_doc
from automation.handlers import BACKUP, DIGEST
from jobs import queue
from jobs.models import Job, JobStatus
from sync.models import SyncRecord
from tests import docs
from workspaces.models import Role

pytestmark = pytest.mark.django_db


@pytest.fixture
def smtp(settings):
    settings.EMAIL_HOST = "mail.example.com"
    return mail


@pytest.fixture
def whatsapp(settings, owner, monkeypatch):
    settings.WHATSAPP_TOKEN, settings.WHATSAPP_PHONE_NUMBER_ID = "secret-token", "1234567890"
    settings.WHATSAPP_ALLOWED_EMAILS = [owner.user.email]
    owner.user.phone = "+254 712 345 678"
    owner.user.save()
    calls = []

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def urlopen(req, timeout):
        calls.append(req)
        return Resp(json.dumps({"id": "media-1"}).encode())

    monkeypatch.setattr(channels.urllib.request, "urlopen", urlopen)
    return calls


def set_automation(workspace, tz="Africa/Nairobi", **automation):
    rec = SyncRecord.objects.get(workspace=workspace, entity="workspace")
    rec.data["settings"]["timezone"] = tz
    rec.data["settings"]["automation"] = automation
    rec.save()


def done_task(ws, setup, **extra):
    return docs.task_doc(ws.pk, setup["project"], status="done", clientId=setup["client"],
                         completedAt="2026-11-10T10:00:00.000Z", **extra)


@pytest.mark.parametrize("hour,text", [
    (0, "Hello"), (4, "Hello"), (5, "Good morning"), (11, "Good morning"), (12, "Good afternoon"),
    (16, "Good afternoon"), (17, "Good evening"), (21, "Good evening"), (22, "Hello"), (23, "Hello")])
def test_salutation_windows(hour, text):
    assert content.salutation(hour) == text


def test_salutation_without_a_name_at_night():
    assert content.salutation(2, named=False) == "Hi there"


def test_uninvoiced_rules_match_the_app(owner, workspace, billing_setup):
    ws, client, project = workspace.pk, billing_setup["client"], billing_setup["project"]
    me = docs.client_doc(ws, name="Me", kind="individual")
    off = docs.project_doc(ws, type_="side", billing=False)
    inv = docs.invoice_doc(ws, client, project)
    line = docs.line_doc(ws, inv["id"])
    owner.push_ok(ws, docs.op("client", me), docs.op("project", off), docs.op("invoice", inv),
                  docs.op("invoice_line", line))
    yes = done_task(workspace, billing_setup, title="Logo")
    owner.push_ok(ws, *[docs.op("task", t) for t in [
        yes,
        done_task(workspace, billing_setup, title="Free", billable=False),
        done_task(workspace, billing_setup, title="Billed", invoiceLineId=line["id"]),
        docs.task_doc(ws, off["id"], status="done", clientId=client, title="Billing off"),
        docs.task_doc(ws, project, status="in_progress", clientId=client, title="Open"),
        docs.task_doc(ws, project, status="done", title="No client"),
    ]])
    recs = content.live(ws, "task", "project", "client", "invoice", "invoice_line", "time_entry")
    assert [(n, [t["title"] for t in ts]) for n, ts in content.uninvoiced(recs)] == [("Acme Synthetic", ["Logo"])]
    # A voided invoice releases its work.
    recs["invoice"][0]["status"] = "void"
    assert {t["title"] for _, ts in content.uninvoiced(recs) for t in ts} == {"Logo", "Billed"}


def test_digest_lists_the_day_and_is_none_when_clear(owner, workspace, billing_setup):
    ws, project = workspace.pk, billing_setup["project"]
    now = datetime(2026, 11, 23, 8, 0, tzinfo=UTC)
    assert content.digest(ws, now, "Joseph") is None
    owner.push_ok(ws, docs.op("task", docs.task_doc(ws, project, title="Late", dueDate="2026-11-20")),
                  docs.op("task", docs.task_doc(ws, project, title="Now", dueDate="2026-11-23", status="in_progress")),
                  docs.op("task", done_task(workspace, billing_setup, title="Logo")))
    subject, text = content.digest(ws, now, "Joseph")
    assert subject == "Your Fyrway plan for Mon 23 Nov"
    assert text.startswith("Good morning Joseph, your Fyrway plan for Mon 23 Nov:")
    assert "*Overdue (1)*\n• Late" in text and "*Due today (1)*\n• Now" in text
    assert "In progress" not in text  # already under Due today
    assert "*Not invoiced (1)*\n• Acme Synthetic: 1 task" in text


def test_digest_always_reports_last_weeks_average(owner, workspace, billing_setup):
    ws, project = workspace.pk, billing_setup["project"]
    now = datetime(2026, 11, 24, 8, 0, tzinfo=ZoneInfo("Africa/Nairobi"))
    when = [
        "2026-11-15T20:59:59.000Z",  # Sunday 23:59 in Nairobi: the week before
        "2026-11-15T21:00:00.000Z",  # Monday 00:00: counts
        "2026-11-18T09:00:00.000Z", "2026-11-22T20:59:59.000Z",
        "2026-11-22T21:00:00.000Z",  # Monday of this week
    ]
    for w in when:
        owner.push_ok(ws, docs.op("task", docs.task_doc(ws, project, title=w, status="done", completedAt=w)))
    _, text = content.digest(ws, now, "Joseph")
    assert text.endswith("Last week: 3 tasks finished, an average of 0.6 a working day.")


def test_backup_restores_in_the_app_format(owner, workspace, billing_setup):
    ws = workspace.pk
    gone = docs.task_doc(ws, billing_setup["project"], title="Gone")
    owner.push_ok(ws, docs.op("task", gone))
    SyncRecord.objects.filter(record_id=gone["id"]).update(deleted=True)
    b = content.backup(workspace)
    assert (b["format"], b["version"], b["workspaceId"]) == ("fyrway-backup", 1, str(ws))
    assert {"workspace", "client", "project", "task"} <= set(b["records"])
    assert b["records"]["task"][0]["deletedAt"]  # Trash stays Trash
    assert all(r["id"] and r["updatedAt"] for rows in b["records"].values() for r in rows)
    name, data, mime = content.backup_file(workspace, timezone.now(), compress_above=10)
    assert name.endswith(".json.gz") and mime == "application/gzip"
    assert json.loads(gzip.decompress(data))["format"] == "fyrway-backup"


def test_nothing_is_sent_without_opting_in(workspace, smtp):
    assert schedule.enqueue_due(datetime(2026, 11, 23, 20, 0, tzinfo=UTC)) == 0
    set_automation(workspace, backup={"enabled": True}, morning={"enabled": True})
    assert schedule.enqueue_due(datetime(2026, 11, 23, 20, 0, tzinfo=UTC)) == 0


def test_schedule_uses_workspace_time_and_never_repeats(workspace):
    set_automation(workspace, digestEmail=True, morning={"enabled": True, "time": "08:00", "frequency": "working_days"})
    at = datetime(2026, 11, 23, 4, 59, tzinfo=UTC)  # Monday 07:59 in Nairobi
    assert schedule.enqueue_due(at) == 0
    assert schedule.enqueue_due(at + timedelta(minutes=1)) == 1
    assert schedule.enqueue_due(at + timedelta(minutes=20)) == 0  # once a day
    assert schedule.enqueue_due(datetime(2026, 11, 24, 8, 30, tzinfo=UTC)) == 0  # over 3 h late
    assert schedule.enqueue_due(datetime(2026, 11, 28, 5, 0, tzinfo=UTC)) == 0  # Saturday
    assert Job.objects.filter(kind=DIGEST).count() == 1


def test_weekly_backup_waits_a_week_and_retries_after_failure(workspace, smtp):
    set_automation(workspace, tz="UTC", backup={"enabled": True, "email": True, "frequency": "weekly", "time": "20:00"})
    t0 = timezone.now().replace(hour=20, minute=5, second=0, microsecond=0)
    assert schedule.enqueue_due(t0) == 1
    job = Job.objects.get(kind=BACKUP)
    job.status = JobStatus.DEAD
    job.save()
    assert schedule.enqueue_due(t0 + timedelta(days=1)) == 1  # yesterday failed: try again
    Job.objects.filter(status=JobStatus.QUEUED).update(
        status=JobStatus.SUCCEEDED, result={"sent": True}, finished_at=t0 + timedelta(days=1))
    assert schedule.enqueue_due(t0 + timedelta(days=3)) == 0
    assert schedule.enqueue_due(t0 + timedelta(days=8)) == 1


def test_worker_emails_the_backup_to_the_owner_only(owner, workspace, billing_setup, smtp):
    set_automation(workspace, tz="UTC", phone="+254700000000",
                   backup={"enabled": True, "email": True, "frequency": "daily", "time": "00:00"})
    queue.schedule_periodic()
    while queue.run_once():
        pass
    [m] = smtp.outbox
    assert m.to == [owner.user.email] and "Restore from backup" in m.body
    name, data, mime = m.attachments[0]
    assert name.startswith("fyrway-backup-") and mime == "application/json"
    assert json.loads(data)["records"]["client"]
    queue.schedule_periodic()
    assert queue.run_once() is None and len(smtp.outbox) == 1


def test_turning_it_off_stops_queued_sends(workspace, smtp):
    set_automation(workspace, tz="UTC", backup={"enabled": True, "email": True, "frequency": "daily", "time": "00:00"})
    schedule.enqueue_due(timezone.now())
    set_automation(workspace, tz="UTC", backup={"enabled": False, "email": True})
    while queue.run_once():
        pass
    assert smtp.outbox == []


def test_status_and_send_now(owner, workspace, billing_setup, add_member, make_user, api_for, smtp):
    base = f"/api/workspaces/{workspace.pk}/automation"
    body = owner.get(base).json()
    assert body["email"] == {"available": True, "to": owner.user.email}
    assert body["whatsapp"]["available"] is False and "set up" in body["whatsapp"]["reason"]
    assert body["lastBackupAt"] is None
    assert owner.post(f"{base}/send", {"kind": "backup", "channel": "email"}).json() == {"sent": True}
    assert len(smtp.outbox) == 1
    assert owner.get(base).json()["lastBackupAt"]
    # Nothing to report.
    assert owner.post(f"{base}/send", {"kind": "digest", "channel": "email"}).status_code == 409
    # Members see neither the owner's contact details nor the send button's effect.
    editor = add_member(workspace, Role.EDITOR)
    seen = editor.get(base).json()
    assert seen["owner"] is False and seen["email"] == {"available": False, "to": ""} and seen["whatsapp"]["to"] == ""
    assert editor.post(f"{base}/send", {"kind": "backup", "channel": "email"}).status_code == 403
    stranger = api_for(make_user())
    assert stranger.get(base).status_code == 404
    assert stranger.post(f"{base}/send", {"kind": "backup", "channel": "email"}).status_code == 404


def test_email_off_and_failures_are_reported(owner, workspace, settings, monkeypatch):
    url = f"/api/workspaces/{workspace.pk}/automation/send"
    resp = owner.post(url, {"kind": "backup", "channel": "email"})
    assert resp.status_code == 502 and "set up" in resp.json()["error"]["message"]
    settings.EMAIL_HOST = "mail.example.com"

    def boom(self, *a, **k):
        raise OSError("535 bad password hunter2")

    monkeypatch.setattr("django.core.mail.EmailMessage.send", boom)
    resp = owner.post(url, {"kind": "backup", "channel": "email"})
    assert resp.status_code == 502 and "hunter2" not in resp.content.decode()


def test_whatsapp_needs_allow_list_and_phone(owner, workspace, whatsapp, settings):
    assert channels.whatsapp_reason(owner.user) == ""
    settings.WHATSAPP_ALLOWED_EMAILS = []
    assert "turned on" in channels.whatsapp_reason(owner.user)
    settings.WHATSAPP_ALLOWED_EMAILS = [owner.user.email]
    owner.user.phone = "0712345678"
    assert "phone number" in channels.whatsapp_reason(owner.user)


def test_whatsapp_backup_is_uploaded_then_sent_as_a_document(owner, workspace, billing_setup, whatsapp, settings):
    url = f"/api/workspaces/{workspace.pk}/automation/send"
    assert owner.post(url, {"kind": "backup", "channel": "whatsapp"}).status_code == 200
    media, message = whatsapp
    assert media.full_url == "https://graph.facebook.com/v23.0/1234567890/media"
    assert b'"format":"fyrway-backup"' in media.data and b'name="type"\r\n\r\ntext/plain' in media.data
    doc = json.loads(message.data)
    assert doc["to"] == "254712345678" and doc["type"] == "document" and doc["document"]["id"] == "media-1"
    assert doc["document"]["filename"].endswith(".txt")
    settings.WHATSAPP_TEMPLATE_BACKUP = "fyrway_backup"
    assert owner.post(url, {"kind": "backup", "channel": "whatsapp"}).status_code == 200
    tpl = json.loads(whatsapp[-1].data)["template"]
    assert tpl["name"] == "fyrway_backup" and "\n" not in tpl["components"][1]["parameters"][0]["text"]


def test_whatsapp_digest_text_and_template(owner, workspace, billing_setup, whatsapp, settings):
    owner.push_ok(workspace.pk, docs.op("task", done_task(workspace, billing_setup, title="Logo")))
    url = f"/api/workspaces/{workspace.pk}/automation/send"
    assert owner.post(url, {"kind": "digest", "channel": "whatsapp"}).status_code == 200
    assert "*Not invoiced (1)*" in json.loads(whatsapp[-1].data)["text"]["body"]
    settings.WHATSAPP_TEMPLATE_DIGEST = "fyrway_plan"
    assert owner.post(url, {"kind": "digest", "channel": "whatsapp"}).status_code == 200
    param = json.loads(whatsapp[-1].data)["template"]["components"][0]["parameters"][0]["text"]
    assert "\n" not in param and "Not invoiced" in param


def test_whatsapp_errors_are_readable_and_never_leak_the_token(owner, workspace, whatsapp, monkeypatch):
    def refuse(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 400, "Bad", {}, io.BytesIO(b'{"error":{"code":131047}}'))

    monkeypatch.setattr(channels.urllib.request, "urlopen", refuse)
    resp = owner.post(f"/api/workspaces/{workspace.pk}/automation/send", {"kind": "backup", "channel": "whatsapp"})
    assert resp.status_code == 502 and "24 hours" in resp.json()["error"]["message"]
    assert "secret-token" not in resp.content.decode()


def test_bad_settings_fall_back_safely():
    a = settings_doc.read({"settings": {"timezone": "Mars/Base",
                                        "automation": {"morning": {"time": "99:99"}, "backup": 3}}})
    assert str(a.tz) == "UTC" and a.digest_time.hour == 8 and a.backup_channels == ()
    assert settings_doc.read({"settings": None}).digest_channels == ()


def test_client_and_workspace_files_sync(owner, workspace, billing_setup):
    def att(owner_type, owner_id):
        return docs.base(workspace.pk, ownerType=owner_type, ownerId=owner_id, filename="a.pdf", mime="application/pdf",
                         size=5, sha256="0" * 64, localKey=None, remoteKey=None, uploadState="local")

    owner.push_ok(workspace.pk, docs.op("attachment", att("client", billing_setup["client"])),
                  docs.op("attachment", att("workspace", str(workspace.pk))))
    [bad] = owner.push(workspace.pk, [docs.op("attachment", att("planet", str(uuid.uuid4())))])
    assert bad["status"] == "rejected"
