"""The built-in "Me (personal)" client (``kind: 'self'``).

Every workspace has exactly one, with a deterministic id so all devices agree on it:
UUID v5 of the lowercase workspace id in ``SELF_CLIENT_NAMESPACE`` (mirrors
``selfClientId`` in ``client/src/app/core/data/defaults.ts``). It is never billable,
never an invoice recipient, and cannot be deleted or archived.
"""

from __future__ import annotations

import uuid

SELF_CLIENT_NAMESPACE = uuid.UUID("5f1c0a3e-7b2d-4c8e-9a41-2d6f0e9b7c15")


def self_client_id(workspace_id) -> uuid.UUID:
    return uuid.uuid5(SELF_CLIENT_NAMESPACE, str(workspace_id).lower())


def is_self_client(workspace_id, client_id, data: dict | None = None) -> bool:
    """True for the workspace's self client (by id) or any client document of kind 'self'."""
    if data is not None and data.get("kind") == "self":
        return True
    try:
        return uuid.UUID(str(client_id)) == self_client_id(workspace_id)
    except ValueError:
        return False
