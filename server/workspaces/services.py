from __future__ import annotations

import logging
import shutil
from pathlib import Path

from django.conf import settings
from django.db import transaction

from .models import Membership, Role, Workspace

logger = logging.getLogger("fyrway.workspaces")


def create_workspace(*, workspace_id, name: str, owner, is_demo: bool = False) -> Workspace:
    with transaction.atomic():
        ws = Workspace.objects.create(id=workspace_id, name=name, owner=owner, is_demo=is_demo)
        Membership.objects.create(workspace=ws, user=owner, role=Role.OWNER)
    return ws


def _media_dirs(workspace_id) -> list[Path]:
    root = Path(settings.MEDIA_ROOT)
    return [root / "attachments" / str(workspace_id), root / "exports" / str(workspace_id)]


def delete_workspace(workspace: Workspace) -> None:
    """Hard-delete a workspace and everything in it (records, billing, files, jobs)."""
    ws_id = workspace.pk
    with transaction.atomic():
        # Billing rows use RESTRICT between themselves; delete leaf-first explicitly.
        from billing.models import Client, IdempotencyKey, Invoice, InvoiceAudit, InvoiceLine, InvoiceSeries, Payment

        IdempotencyKey.objects.filter(workspace_id=ws_id).delete()
        InvoiceAudit.objects.filter(workspace_id=ws_id).delete()
        Payment.objects.filter(invoice__workspace_id=ws_id).delete()
        InvoiceLine.objects.filter(invoice__workspace_id=ws_id).delete()
        Invoice.objects.filter(workspace_id=ws_id).delete()
        InvoiceSeries.objects.filter(workspace_id=ws_id).delete()
        Client.objects.filter(workspace_id=ws_id).delete()
        workspace.delete()  # cascades: memberships, sync records, applied ops, stored files, jobs

        def _remove_files():
            for d in _media_dirs(ws_id):
                shutil.rmtree(d, ignore_errors=True)

        transaction.on_commit(_remove_files)
    logger.info("workspace deleted id=%s", ws_id)


def delete_user_and_data(user) -> None:
    with transaction.atomic():
        for ws in Workspace.objects.filter(owner=user):
            delete_workspace(ws)
        user.delete()
