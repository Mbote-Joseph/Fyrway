from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError
from workspaces.access import require_role
from workspaces.models import Role

from .providers import get_provider


class SuggestRequestSerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    kind = serializers.ChoiceField(choices=["tasks", "wbs", "requirements"])
    context = serializers.CharField(max_length=20000)
    limit = serializers.IntegerField(min_value=1, max_value=50, default=10)


class SuggestionSerializer(serializers.Serializer):
    title = serializers.CharField()
    detail = serializers.CharField(allow_blank=True)


class SuggestResponseSerializer(serializers.Serializer):
    proposalOnly = serializers.BooleanField(help_text="Always true: nothing is written server-side.")
    suggestions = SuggestionSerializer(many=True)


class SuggestView(APIView):
    throttle_scope = "ai"

    @extend_schema(tags=["ai"], request=SuggestRequestSerializer,
                   responses={200: SuggestResponseSerializer, 501: None},
                   summary="Propose tasks/WBS/requirements (501 unless AI_PROVIDER_API_KEY is set)")
    def post(self, request):
        provider = get_provider()
        if provider is None:
            raise ApiError("AI suggestions are not configured on this server.", code="ai_not_configured",
                           status_code=501)
        ser = SuggestRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        v = ser.validated_data
        require_role(request.user, v["workspaceId"], Role.EDITOR)
        suggestions = provider.suggest(v["kind"], v["context"], limit=v["limit"])
        return Response({"proposalOnly": True, "suggestions": suggestions[: v["limit"]]})


class StatusResponseSerializer(serializers.Serializer):
    available = serializers.BooleanField()


class StatusView(APIView):
    @extend_schema(tags=["ai"], responses={200: StatusResponseSerializer},
                   summary="Whether AI suggestions are configured (no project data is sent)")
    def get(self, request):
        return Response({"available": get_provider() is not None})
