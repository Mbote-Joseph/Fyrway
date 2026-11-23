from __future__ import annotations

from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError
from jobs.models import Job, JobStatus
from workspaces.access import require_role
from workspaces.models import Role

from . import channels
from .handlers import BACKUP, KINDS, deliver
from .schedule import backup_jobs


class EmailChannelSerializer(serializers.Serializer):
    available = serializers.BooleanField()
    to = serializers.CharField(allow_blank=True)


class WhatsAppChannelSerializer(EmailChannelSerializer):
    reason = serializers.CharField(allow_blank=True)


class AutomationStatusSerializer(serializers.Serializer):
    email = EmailChannelSerializer()
    whatsapp = WhatsAppChannelSerializer()
    owner = serializers.BooleanField()
    lastBackupAt = serializers.DateTimeField(allow_null=True)
    lastError = serializers.CharField(allow_null=True)


class AutomationSendSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=list(KINDS))
    channel = serializers.ChoiceField(choices=["email", "whatsapp"])


class AutomationSentSerializer(serializers.Serializer):
    sent = serializers.BooleanField()


class AutomationStatusView(APIView):
    @extend_schema(tags=["automation"], responses=AutomationStatusSerializer,
                   summary="What the server can send for this workspace, and the last backup")
    def get(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.VIEWER)
        user = m.workspace.owner
        owner = user.pk == request.user.pk
        reason = channels.whatsapp_reason(user)
        jobs = backup_jobs(workspace_id)
        sent = [j for j in jobs.filter(status=JobStatus.SUCCEEDED).order_by("-finished_at")[:20]
                if (j.result or {}).get("sent")]
        dead = jobs.filter(status=JobStatus.DEAD).order_by("-finished_at").first()
        # A failure stops mattering once a later backup went out.
        failed = dead is not None and not (sent and sent[0].finished_at >= dead.finished_at)
        return Response({
            "email": {"available": owner and channels.email_available(), "to": user.email if owner else ""},
            "whatsapp": {"available": owner and not reason, "to": channels.phone_of(user) if owner else "",
                         "reason": reason if owner else "only the workspace owner can receive these"},
            "owner": owner,
            "lastBackupAt": sent[0].finished_at if sent else None,
            "lastError": dead.last_error.split(": ", 1)[-1][:300] if failed and owner else None,
        })


class AutomationSendView(APIView):
    throttle_scope = "automation"

    @extend_schema(tags=["automation"], request=AutomationSendSerializer, responses=AutomationSentSerializer,
                   summary="Send the plan or a backup to the owner now (owner only)")
    def post(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.OWNER)
        ser = AutomationSendSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        kind, channel = ser.validated_data["kind"], ser.validated_data["channel"]
        try:
            result = deliver(m.workspace, kind, channel)
        except channels.ChannelError as exc:
            raise ApiError(str(exc), code="channel_failed", status_code=502) from exc
        if not result["sent"]:
            raise ApiError("Nothing is due or waiting to be invoiced, so there is no plan to send.",
                           code="nothing_to_send", status_code=409)
        if kind == "backup":
            # Recorded like a scheduled one, so "last backup" and the weekly rhythm follow it.
            Job.objects.create(kind=BACKUP, payload={"workspaceId": str(workspace_id), "channel": channel},
                               status=JobStatus.SUCCEEDED, attempts=1, result=result, workspace=m.workspace,
                               created_by=request.user, finished_at=timezone.now())
        return Response({"sent": True})
