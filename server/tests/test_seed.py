import pytest
from django.core.management import call_command

from accounts.models import User
from billing.models import Invoice
from billing.self_client import self_client_id
from sync.models import SyncRecord
from workspaces.models import Workspace

pytestmark = pytest.mark.django_db


def test_seed_demo_creates_flagged_synthetic_data_and_deletes_it(capsys):
    call_command("seed_demo", "--email", "demo@example.com", "--password", "Demo-password-123")
    user = User.objects.get(email="demo@example.com")
    assert user.is_demo
    ws = Workspace.objects.get(owner=user)
    assert ws.is_demo
    records = SyncRecord.objects.filter(workspace=ws)
    # Payment docs are authored by the server's payment command (types.ts Payment has no demo flag).
    assert all(r.data.get("demo") is True for r in records.exclude(entity="payment"))
    types = {r.data["type"] for r in records.filter(entity="project")}
    assert types == {"freelance", "thesis", "senior", "side", "personal"}
    assert records.filter(entity="dependency").count() == 5
    assert records.filter(entity="note").exists() and records.filter(entity="reminder").exists()
    invoices = Invoice.objects.filter(workspace=ws)
    assert {i.currency for i in invoices} == {"USD", "AED", "KES"}
    assert sorted(i.status for i in invoices) == ["draft", "issued", "paid", "partially_paid"]
    assert any(i.is_overdue for i in invoices)
    # Every task belongs to a client; the "Me" client exists; one project has tasks for two clients.
    clients = {str(r.record_id): r.data for r in records.filter(entity="client")}
    assert str(self_client_id(ws.pk)) in clients and clients[str(self_client_id(ws.pk))]["kind"] == "self"
    tasks = [r.data for r in records.filter(entity="task")]
    assert all(t.get("clientId") in clients for t in tasks)
    per_project: dict[str, set] = {}
    for t in tasks:
        per_project.setdefault(t["projectId"], set()).add(t["clientId"])
    assert any(len(c) >= 2 for c in per_project.values())
    assert set(invoices.exclude(number=None).values_list("number", flat=True)) == {"DEMO-0001", "DEMO-0002",
                                                                                   "DEMO-0003"}

    call_command("seed_demo", "--delete")
    assert not Workspace.objects.filter(pk=ws.pk).exists()
    assert not User.objects.filter(email="demo@example.com").exists()
    assert not SyncRecord.objects.filter(workspace_id=ws.pk).exists()


def test_seed_refuses_real_account(make_user):
    from django.core.management.base import CommandError

    make_user("real@example.com")
    with pytest.raises(CommandError):
        call_command("seed_demo", "--email", "real@example.com")
