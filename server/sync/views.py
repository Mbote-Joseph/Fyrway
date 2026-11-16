from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from workspaces.access import require_role
from workspaces.models import Role

from . import services
from .serializers import (
    PullQuerySerializer,
    PullResponseSerializer,
    PushOpSerializer,
    PushRequestSerializer,
    PushResponseSerializer,
)


class PushView(APIView):
    throttle_scope = "sync"

    @extend_schema(
        tags=["sync"], request=PushRequestSerializer, responses=PushResponseSerializer,
        summary="Push outbox ops",
        description="Each op is applied in its own transaction: duplicate (opId seen) → stored result; "
                    "validation/permission failure → rejected; baseVersion ≠ server version → conflict with "
                    "the server copy; otherwise applied with a new version and seq. Viewer members receive "
                    "`rejected` for every op. Op shape: " + ", ".join(PushOpSerializer().fields.keys()) + ".",
    )
    def post(self, request):
        ser = PushRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        membership = require_role(request.user, ser.validated_data["workspaceId"], Role.VIEWER)
        device_id = ser.validated_data.get("deviceId")
        result = services.push(membership, request.user, device_id, ser.validated_data["ops"])
        return Response(result)


class PullView(APIView):
    throttle_scope = "sync"

    @extend_schema(
        tags=["sync"], responses=PullResponseSerializer, summary="Pull records after a cursor",
        parameters=[
            OpenApiParameter("workspaceId", str, required=True),
            OpenApiParameter("cursor", int, required=False),
            OpenApiParameter("limit", int, required=False),
        ],
    )
    def get(self, request):
        ser = PullQuerySerializer(data=request.query_params)
        ser.is_valid(raise_exception=True)
        membership = require_role(request.user, ser.validated_data["workspaceId"], Role.VIEWER)
        return Response(services.pull(membership, ser.validated_data["cursor"], ser.validated_data["limit"]))
