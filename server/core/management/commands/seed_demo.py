"""Create (or remove) synthetic demo data. Every record carries ``demo: true``.

    python manage.py seed_demo --email demo@example.com [--password ...]
    python manage.py seed_demo --delete

All records go through the same validation path as device pushes, and invoices are issued /
paid through the authoritative billing commands. Names, amounts and contacts are synthetic.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import User
from billing.self_client import self_client_id
from billing.services import issue_invoice, record_payment
from sync.services import apply_op
from workspaces.models import Membership, Workspace
from workspaces.services import create_workspace, delete_workspace


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Seeder:
    def __init__(self, user, workspace):
        self.user = user
        self.ws = workspace
        self.membership = Membership.objects.get(workspace=workspace, user=user)
        self.now = datetime.now(UTC)
        self.today = self.now.date()

    def base(self, rec_id=None, **fields) -> dict:
        stamp = _iso(self.now)
        return {"id": str(rec_id or uuid.uuid4()), "workspaceId": str(self.ws.pk), "createdAt": stamp,
                "updatedAt": stamp, "version": 0, "deletedAt": None, "demo": True, **fields}

    def put(self, entity: str, doc: dict) -> dict:
        result = apply_op(self.membership, self.user, None, {
            "opId": str(uuid.uuid4()), "entity": entity, "id": doc["id"], "baseVersion": 0, "data": doc,
            "deleted": False})
        if result["status"] != "applied":
            raise CommandError(f"seed {entity} failed: {result}")
        return doc

    def day(self, offset: int) -> str:
        return (self.today + timedelta(days=offset)).isoformat()

    # ---------------------------------------------------------------- builders

    def workspace_record(self):
        self.put("workspace", self.base(self.ws.pk, name=self.ws.name, mode="synced", localInvoiceSeq=0, issuer={
            "businessName": "Ember & Ink Studio (demo)", "contactName": "Demo Owner", "email": "studio@example.com",
            "address": "1 Example Street, Sampletown", "paymentInstructions": "Bank transfer: DEMO-0000-0000",
            "invoicePrefix": "DEMO", "defaultCurrency": "USD", "defaultTaxRate": "0", "defaultTaxLabel": "VAT",
            "defaultPaymentTermsDays": 14,
        }, settings={
            "workingDays": [1, 2, 3, 4, 5], "holidays": [], "weeklyCapacityHours": 40, "wipLimit": 4,
            "statusWipLimits": {"in_progress": 3, "in_review": 2}, "agingThresholdDays": 7, "timezone": "UTC",
            "privacyMode": False, "traceabilityExpected": True,
        }))

    def client(self, name, currency, kind="individual", **extra):
        email = f"accounts@{name.split()[0].lower()}.example.com"
        return self.put("client", self.base(name=name, kind=kind, email=email, defaultCurrency=currency,
                                            notes="Synthetic client", **extra))

    def self_client(self):
        """The built-in "Me (personal)" client (deterministic id, never billed)."""
        return self.put("client", self.base(self_client_id(self.ws.pk), name="Me (personal)", kind="self",
                                            defaultCurrency="USD", hourlyRate=None, members=[],
                                            notes="Your own work. Never billed."))

    def project(self, name, type_, client=None, currency="USD", color="#E8572A"):
        billing = type_ == "freelance"
        return self.put("project", self.base(
            name=name, type=type_, status="active", clientId=client["id"] if client else None,
            billingEnabled=billing, currency=currency, hourlyRate="85.00" if billing else None, color=color,
            objective=f"Deliver the {name} outcomes", scope="Synthetic demo scope", reviewCriteria="Reviewed",
            owners=["Demo Owner"], contacts=[], plannedStart=self.day(-21), plannedEnd=self.day(40), wipLimit=0,
            tags=["demo"], customFields=[]))

    def task(self, project, title, status, due, client=None, **extra):
        # Every task belongs to a client: the given one, else the project's default client, else "Me".
        client_id = client["id"] if client else project.get("clientId") or str(self_client_id(self.ws.pk))
        doc = self.base(projectId=project["id"], clientId=client_id, title=title, description="", status=status,
                        priority="medium",
                        workType="planned", dueDate=self.day(due), constraint="asap", commitment="committed",
                        milestone=False, blocked=False, checklist=[], acceptance=[], tags=["demo"], progress=0,
                        order=1, billable=project["billingEnabled"], customFields=[], origin="template", **extra)
        if status == "done":
            doc["progress"] = 100
        return self.put("task", doc)

    def event(self, task, at, frm, to):
        self.put("event", self.base(entityType="task", entityId=task["id"], projectId=task["projectId"],
                                    type="status_changed", at=_iso(at), actor="Demo Owner", **{"from": frm, "to": to}))

    def run(self):
        self.workspace_record()
        self.self_client()
        acme = self.client("Acme Synthetic Ltd", "USD", kind="group", members=[
            {"id": str(uuid.uuid4()), "name": "Dana Example", "role": "Product owner", "email": "dana@example.com"},
        ])
        dunes = self.client("Dunes Example LLC", "AED", kind="group")
        savanna = self.client("Savanna Sample Co", "KES", kind="group")
        lina = self.client("Lina Sample", "USD", hourlyRate="95.00")

        projects = {
            "freelance": self.project("Website rebuild", "freelance", acme),
            "thesis": self.project("MSc thesis", "thesis", color="#5B2A4E"),
            "senior": self.project("Senior capstone", "senior", color="#B23A2B"),
            "side": self.project("Recipe app", "side", color="#F2B544"),
            "personal": self.project("Home & health", "personal", color="#2E7D6B"),
        }
        uae = self.project("Brand refresh", "freelance", dunes, currency="AED")
        kenya = self.project("Field data portal", "freelance", savanna, currency="KES")

        for kind, project in projects.items():
            phase = self.put("wbs_node", self.base(projectId=project["id"], kind="phase", title="Phase 1", order=1,
                                                   milestone=True, milestoneDate=self.day(14), approved=False,
                                                   locked=False, origin="template"))
            t1 = self.task(project, f"{kind}: plan", "done", -10, wbsNodeId=phase["id"])
            t2 = self.task(project, f"{kind}: build", "in_progress", 5, wbsNodeId=phase["id"])
            t3 = self.task(project, f"{kind}: review", "backlog", 12, wbsNodeId=phase["id"])
            self.task(project, f"{kind}: overdue follow-up", "ready", -2)
            if kind == "freelance":
                # One project, tasks for two clients (Acme is the default; Lina gets her own task).
                self.task(project, "Portfolio page for Lina", "done", -4, client=lina)
            self.put("dependency", self.base(projectId=project["id"], predecessorId=t2["id"],
                                             successorId=t3["id"], type="FS", lagDays=0))
            self.event(t1, self.now - timedelta(days=14), "ready", "in_progress")
            self.event(t1, self.now - timedelta(days=11), "in_progress", "done")
            self.event(t2, self.now - timedelta(days=3), "ready", "in_progress")
            self.put("note", self.base(projectId=project["id"], kind="sticky", title="Next step",
                                       body="Synthetic sticky note", color="glow", tags=["demo"], pinned=True,
                                       linkedTaskIds=[t2["id"]], attachmentIds=[], rev=1))
            anchor = datetime.combine(self.today + timedelta(days=5), datetime.min.time(), UTC)
            self.put("reminder", self.base(targetType="task", targetId=t2["id"], title=f"{t2['title']} due",
                                           body="", anchorAt=_iso(anchor), offsetMinutes=60, timezone="UTC",
                                           nextFireAt=_iso(anchor - timedelta(minutes=60)), mode="notification",
                                           sound=True, state="scheduled", osId=secrets.randbelow(2**31)))

        invoices = []
        for client, project, currency, lines in (
            (acme, projects["freelance"], "USD", [("12.5", "85.00"), ("1", "400.00")]),
            (dunes, uae, "AED", [("8", "350.00")]),
            (savanna, kenya, "KES", [("20", "6500.00"), ("1", "15000.00")]),
            (acme, projects["freelance"], "USD", [("3", "85.00")]),
        ):
            inv = self.put("invoice", self.base(clientId=client["id"], projectId=project["id"], number=None,
                                                currency=currency, status="draft", issueDate=None, dueDate=None,
                                                discountPercent="0", taxRate="16" if currency == "KES" else "5"
                                                if currency == "AED" else "0", taxLabel="VAT", notes="Demo invoice",
                                                paymentInstructions=""))
            for i, (qty, rate) in enumerate(lines):
                self.put("invoice_line", self.base(invoiceId=inv["id"], description=f"Synthetic work item {i + 1}",
                                                   quantity=qty, unitRate=rate, discountPercent="0", order=i,
                                                   sourceType="manual", sourceIds=[]))
            invoices.append(inv["id"])

        # USD: issued + partially paid; AED: issued and overdue; KES: paid in full; last USD stays draft.
        issue_invoice(self.user, invoices[0], f"demo-issue-{invoices[0]}")
        record_payment(self.user, invoices[0], f"demo-pay-{invoices[0]}", amount=Decimal("500.00"),
                       reference="DEMO-TRANSFER-1")
        past = self.today - timedelta(days=30)
        issue_invoice(self.user, invoices[1], f"demo-issue-{invoices[1]}", issue_date=past,
                      due_date=past + timedelta(days=14))
        body, _, _ = issue_invoice(self.user, invoices[2], f"demo-issue-{invoices[2]}")
        record_payment(self.user, invoices[2], f"demo-pay-{invoices[2]}",
                       amount=Decimal(body["invoice"]["totalsSnapshot"]["total"]), reference="DEMO-MPESA-1")


class Command(BaseCommand):
    help = "Create or delete synthetic demo data (flagged demo: true)."

    def add_arguments(self, parser):
        parser.add_argument("--email", default="demo@example.com")
        parser.add_argument("--password", default=None, help="Defaults to a random password printed once.")
        parser.add_argument("--delete", action="store_true", help="Remove every demo workspace and demo user.")

    def handle(self, *args, email, password, delete, **opts):
        if delete:
            n_ws = 0
            for ws in Workspace.objects.filter(is_demo=True):
                delete_workspace(ws)
                n_ws += 1
            n_users = 0
            for user in User.objects.filter(is_demo=True):
                if not Membership.objects.filter(user=user).exists():
                    user.delete()
                    n_users += 1
            self.stdout.write(self.style.SUCCESS(f"Deleted {n_ws} demo workspace(s) and {n_users} demo user(s)."))
            return

        email = email.strip().lower()
        user = User.objects.filter(email=email).first()
        generated = None
        if user is None:
            generated = password or secrets.token_urlsafe(12)
            user = User.objects.create_user(email, generated, name="Demo Owner", first_name="Demo",
                                            last_name="Owner", phone="+254700000000", is_demo=True)
        elif not user.is_demo:
            raise CommandError(f"{email} is a real (non-demo) account; refusing to attach demo data to it.")
        with transaction.atomic():
            ws = create_workspace(workspace_id=uuid.uuid4(), name="Fyrway demo", owner=user, is_demo=True)
            Seeder(user, ws).run()
        self.stdout.write(self.style.SUCCESS(f"Demo workspace {ws.pk} created for {email}."))
        if generated and not password:
            self.stdout.write(f"Generated password (shown once): {generated}")
        self.stdout.write(f"Started: {date.today().isoformat()}. Remove with: python manage.py seed_demo --delete")
