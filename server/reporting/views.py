from datetime import timedelta

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from workspaces.access import require_role
from workspaces.models import Role

from .flow import flow_report

MAX_RANGE_DAYS = 366


class FlowQuerySerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    to = serializers.DateField(required=False)
    # "from" is a Python keyword; mapped in validate().

    def validate(self, attrs):
        raw_from = self.initial_data.get("from")
        end = attrs.get("to") or timezone.localdate()
        start = serializers.DateField().to_internal_value(raw_from) if raw_from else end - timedelta(days=27)
        if start > end:
            raise serializers.ValidationError({"from": ["from must be on or before to."]})
        if (end - start).days >= MAX_RANGE_DAYS:
            raise serializers.ValidationError({"from": [f"Range is limited to {MAX_RANGE_DAYS} days."]})
        attrs["start"], attrs["end"] = start, end
        return attrs


class FlowReportSerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    timezone = serializers.CharField()
    window = serializers.JSONField(help_text="{from, to (exclusive), days}")
    wip = serializers.JSONField(help_text="{count, byStatus, taskIds}")
    throughput = serializers.JSONField(help_text="{count, perWeek, taskIds}")
    leadTime = serializers.JSONField(help_text="DurationStats")
    cycleTime = serializers.JSONField(help_text="DurationStats + excludedTaskIds")
    agingWip = serializers.JSONField()
    reopened = serializers.JSONField()
    definitions = serializers.CharField()


class FlowReportView(APIView):
    @extend_schema(tags=["reports"], responses=FlowReportSerializer,
                   summary="Flow metrics (WIP, throughput, lead/cycle time)",
                   description="Same definitions as the client (docs/metrics.md).",
                   parameters=[OpenApiParameter("workspaceId", str, required=True),
                               OpenApiParameter("from", str, required=False, description="YYYY-MM-DD (default to-27d)"),
                               OpenApiParameter("to", str, required=False, description="YYYY-MM-DD (default today)")])
    def get(self, request):
        ser = FlowQuerySerializer(data=request.query_params)
        ser.is_valid(raise_exception=True)
        m = require_role(request.user, ser.validated_data["workspaceId"], Role.VIEWER)
        return Response(flow_report(m.workspace, ser.validated_data["start"], ser.validated_data["end"]))
