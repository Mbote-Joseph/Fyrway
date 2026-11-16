from __future__ import annotations

from django.db import IntegrityError, transaction
from drf_spectacular.utils import extend_schema
from rest_framework import generics, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from core.errors import ApiError, Conflict

from .access import require_role
from .models import Membership, Role, Workspace
from .serializers import (
    InviteSerializer,
    MemberRoleSerializer,
    MembershipSerializer,
    WorkspaceCreateSerializer,
    WorkspaceSerializer,
    WorkspaceUpdateSerializer,
)
from .services import create_workspace, delete_workspace


def _roles_for(user) -> dict:
    return dict(Membership.objects.filter(user=user).values_list("workspace_id", "role"))


class WorkspaceListCreateView(generics.ListAPIView):
    serializer_class = WorkspaceSerializer

    def get_queryset(self):
        return Workspace.objects.filter(memberships__user=self.request.user).order_by("created_at")

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "roles": _roles_for(self.request.user)}

    @extend_schema(tags=["workspaces"], summary="List workspaces the user is a member of")
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

    @extend_schema(tags=["workspaces"], request=WorkspaceCreateSerializer,
                   responses={200: WorkspaceSerializer, 201: WorkspaceSerializer},
                   summary="Link (enable sync for) a workspace",
                   description="Creates the server workspace with the client-supplied UUID and makes the "
                               "caller owner. Repeating the call as the owner is idempotent (200). An id "
                               "already used by someone else returns 409.")
    def post(self, request):
        ser = WorkspaceCreateSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        ws_id = ser.validated_data["id"]
        existing = Workspace.objects.filter(pk=ws_id).first()
        if existing is not None:
            if existing.owner_id == request.user.pk:
                data = WorkspaceSerializer(existing, context={"roles": _roles_for(request.user)}).data
                return Response(data, status=status.HTTP_200_OK)
            raise Conflict("This workspace id is already in use.", code="workspace_id_taken")
        try:
            ws = create_workspace(workspace_id=ws_id, name=ser.validated_data["name"], owner=request.user)
        except IntegrityError as exc:
            raise Conflict("This workspace id is already in use.", code="workspace_id_taken") from exc
        data = WorkspaceSerializer(ws, context={"roles": _roles_for(request.user)}).data
        return Response(data, status=status.HTTP_201_CREATED)


class WorkspaceDetailView(APIView):
    @extend_schema(tags=["workspaces"], responses=WorkspaceSerializer)
    def get(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.VIEWER)
        return Response(WorkspaceSerializer(m.workspace, context={"roles": {m.workspace_id: m.role}}).data)

    @extend_schema(tags=["workspaces"], request=WorkspaceUpdateSerializer, responses=WorkspaceSerializer)
    def patch(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.OWNER)
        ser = WorkspaceUpdateSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        m.workspace.name = ser.validated_data["name"]
        m.workspace.save(update_fields=["name", "updated_at"])
        return Response(WorkspaceSerializer(m.workspace, context={"roles": {m.workspace_id: m.role}}).data)

    @extend_schema(tags=["workspaces"], responses={204: None},
                   description="Owner only. Permanently deletes the server copy of the workspace: all "
                               "synced records, billing rows, attachments and jobs. Devices keep their "
                               "local copy.")
    def delete(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.OWNER)
        delete_workspace(m.workspace)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MemberListView(APIView):
    @extend_schema(tags=["workspaces"], responses=MembershipSerializer(many=True))
    def get(self, request, workspace_id):
        require_role(request.user, workspace_id, Role.VIEWER)
        qs = Membership.objects.filter(workspace_id=workspace_id).select_related("user")
        return Response(MembershipSerializer(qs, many=True).data)

    @extend_schema(tags=["workspaces"], request=InviteSerializer, responses={201: MembershipSerializer},
                   summary="Invite an existing user by email (owner only)")
    def post(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.OWNER)
        ser = InviteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        invitee = User.objects.filter(email=ser.validated_data["email"].strip().lower(), is_active=True).first()
        if invitee is None:
            raise ApiError("No Fyrway account uses that email.", code="user_not_found", status_code=404)
        with transaction.atomic():
            if Membership.objects.filter(workspace=m.workspace, user=invitee).exists():
                raise Conflict("That user is already a member.", code="already_member")
            member = Membership.objects.create(workspace=m.workspace, user=invitee,
                                               role=ser.validated_data["role"], invited_by=request.user)
        return Response(MembershipSerializer(member).data, status=status.HTTP_201_CREATED)


class MemberDetailView(APIView):
    def _target(self, workspace_id, user_id) -> Membership:
        target = Membership.objects.filter(workspace_id=workspace_id, user_id=user_id).select_related("user").first()
        if target is None:
            raise ApiError("Member not found.", code="not_found", status_code=404)
        return target

    @extend_schema(tags=["workspaces"], request=MemberRoleSerializer, responses=MembershipSerializer)
    def patch(self, request, workspace_id, user_id):
        require_role(request.user, workspace_id, Role.OWNER)
        target = self._target(workspace_id, user_id)
        if target.role == Role.OWNER:
            raise Conflict("The owner's role cannot be changed.", code="owner_immutable")
        ser = MemberRoleSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        target.role = ser.validated_data["role"]
        target.save(update_fields=["role"])
        return Response(MembershipSerializer(target).data)

    @extend_schema(tags=["workspaces"], responses={204: None},
                   description="Owner removes a member, or a member leaves (removes themselves).")
    def delete(self, request, workspace_id, user_id):
        own = require_role(request.user, workspace_id, Role.VIEWER)
        target = self._target(workspace_id, user_id)
        if target.user_id != request.user.pk and own.role != Role.OWNER:
            raise ApiError("Only the owner can remove members.", code="permission_denied", status_code=403)
        if target.role == Role.OWNER:
            raise Conflict("The owner cannot be removed; delete the workspace instead.", code="owner_immutable")
        target.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
