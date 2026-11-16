"""Object-level workspace access. Non-members get 404 (existence is not disclosed)."""

from __future__ import annotations

import uuid

from rest_framework import permissions

from core.errors import ApiError

from .models import ROLE_RANK, Membership, Role, Workspace


def get_membership(user, workspace_id) -> Membership | None:
    if not user or not user.is_authenticated:
        return None
    try:
        workspace_id = uuid.UUID(str(workspace_id))
    except (ValueError, TypeError):
        return None
    return Membership.objects.select_related("workspace").filter(workspace_id=workspace_id, user=user).first()


def require_role(user, workspace_id, minimum: str = Role.VIEWER) -> Membership:
    membership = get_membership(user, workspace_id)
    if membership is None:
        raise ApiError("Workspace not found.", code="not_found", status_code=404)
    if not membership.has_role(minimum):
        raise ApiError(f"This action requires the {minimum} role.", code="permission_denied", status_code=403)
    return membership


def role_at_least(role: str, minimum: str) -> bool:
    return ROLE_RANK[Role(role)] >= ROLE_RANK[Role(minimum)]


class WorkspaceRolePermission(permissions.BasePermission):
    """Object-level check for views whose object is a Workspace (or has ``workspace``).

    Views set ``required_roles = {"GET": "viewer", "PATCH": "owner", ...}``.
    """

    def has_object_permission(self, request, view, obj):
        workspace = obj if isinstance(obj, Workspace) else obj.workspace
        minimum = getattr(view, "required_roles", {}).get(request.method, Role.OWNER)
        require_role(request.user, workspace.pk, minimum)
        return True
