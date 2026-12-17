import logging
import re

from drf_spectacular.utils import OpenApiResponse, PolymorphicProxySerializer, extend_schema, extend_schema_field
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError
from workspaces.access import require_role
from workspaces.models import Role

from .providers import ProviderError, get_provider
from .schema import DEPENDENCY_TYPES, KINDS, PRIORITIES, normalize_suggestions

logger = logging.getLogger(__name__)


class SuggestRequestSerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    kind = serializers.ChoiceField(
        choices=["tasks", "wbs", "requirements", "plan"],
        help_text="Focus. `plan` lets the provider mix requirements, tasks, estimates and dependencies.")
    context = serializers.CharField(max_length=20000, help_text="Project text the user approved for sending.")
    limit = serializers.IntegerField(min_value=1, max_value=50, default=10)


class RequirementProposalSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    description = serializers.CharField(allow_blank=True)
    priority = serializers.ChoiceField(choices=PRIORITIES)
    acceptanceCriteria = serializers.ListField(child=serializers.CharField())


class TaskProposalSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    estimateMinutes = serializers.IntegerField(allow_null=True, min_value=1)
    requirementRef = serializers.CharField(allow_null=True, help_text="REQ-nnn the task delivers, if any.")


class EstimateProposalSerializer(serializers.Serializer):
    taskTitle = serializers.CharField(help_text="Title of an existing task (matched on the device).")
    estimateMinutes = serializers.IntegerField(min_value=1)


class DependencyProposalSerializer(serializers.Serializer):
    predecessorTitle = serializers.CharField(help_text="Title of an existing task.")
    successorTitle = serializers.CharField(help_text="Title of an existing task.")
    type = serializers.ChoiceField(choices=DEPENDENCY_TYPES)
    lagDays = serializers.IntegerField(min_value=-999, max_value=999)


@extend_schema_field(PolymorphicProxySerializer(
    component_name="AiProposal",
    serializers=[RequirementProposalSerializer, TaskProposalSerializer, EstimateProposalSerializer,
                 DependencyProposalSerializer],
    resource_type_field_name=None,
))
class ProposalField(serializers.JSONField):
    pass


class SuggestionSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=KINDS)
    title = serializers.CharField(help_text="Legacy summary line (kept for older clients).")
    detail = serializers.CharField(allow_blank=True, help_text="Legacy detail text (kept for older clients).")
    proposed = ProposalField(help_text="Kind-specific proposed fields; shape depends on `kind`.")
    rationale = serializers.CharField(allow_blank=True)
    assumptions = serializers.ListField(child=serializers.CharField(),
                                        help_text="Assumptions not stated in the project text.")


class SuggestResponseSerializer(serializers.Serializer):
    proposalOnly = serializers.BooleanField(help_text="Always true: nothing is written server-side.")
    suggestions = SuggestionSerializer(many=True)
    dropped = serializers.IntegerField(help_text="Provider items discarded by server-side validation.")


class SuggestView(APIView):
    throttle_scope = "ai"

    @extend_schema(
        tags=["ai"], request=SuggestRequestSerializer,
        responses={200: SuggestResponseSerializer,
                   501: OpenApiResponse(description="AI is not configured (no AI_PROVIDER_API_KEY)."),
                   502: OpenApiResponse(description="The AI provider failed; `error.message` is safe to show.")},
        summary="Propose requirements/tasks/estimates/dependencies (501 unless AI_PROVIDER_API_KEY is set)")
    def post(self, request):
        provider = get_provider()
        if provider is None:
            raise ApiError("AI suggestions are not configured on this server.", code="ai_not_configured",
                           status_code=501)
        ser = SuggestRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        v = ser.validated_data
        require_role(request.user, v["workspaceId"], Role.EDITOR)
        try:
            raw = provider.suggest(v["kind"], v["context"], limit=v["limit"])
        except ProviderError as e:
            raise ApiError(str(e), code="ai_provider_error", status_code=502) from None
        suggestions, dropped = normalize_suggestions(raw, request_kind=v["kind"], limit=v["limit"])
        if dropped:
            logger.info("AI suggestions: dropped %d invalid item(s)", dropped)
        return Response({"proposalOnly": True, "suggestions": suggestions, "dropped": dropped})


class StatusResponseSerializer(serializers.Serializer):
    available = serializers.BooleanField()


class StatusView(APIView):
    @extend_schema(tags=["ai"], responses={200: StatusResponseSerializer},
                   summary="Whether AI suggestions are configured (no project data is sent)")
    def get(self, request):
        return Response({"available": get_provider() is not None})


# ---------------------------------------------------------------- drafting

DRAFT_TASKS = ("client_update", "quote_lines")


class DraftRequestSerializer(serializers.Serializer):
    workspaceId = serializers.UUIDField()
    task = serializers.ChoiceField(choices=DRAFT_TASKS)
    context = serializers.CharField(max_length=20000, trim_whitespace=True)


class DraftView(APIView):
    """Drafts text (a client update, or quote lines from a client message). Nothing is saved:
    the app shows the draft for the user to edit, and they decide what to send or keep."""

    throttle_scope = "ai"

    @extend_schema(tags=["ai"], request=DraftRequestSerializer,
                   responses={200: OpenApiResponse(description="client_update: {message}; quote_lines: {lines, notes}"),
                              501: OpenApiResponse(description="AI is not configured."),
                              502: OpenApiResponse(description="The AI provider failed; message is safe to show.")},
                   summary="Draft a client update or quote lines (501 unless AI_PROVIDER_API_KEY is set)")
    def post(self, request):
        provider = get_provider()
        if provider is None:
            raise ApiError("AI drafting is not configured on this server.", code="ai_not_configured", status_code=501)
        ser = DraftRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        v = ser.validated_data
        require_role(request.user, v["workspaceId"], Role.EDITOR)
        try:
            data = provider.draft(v["task"], v["context"])
        except ProviderError as e:
            raise ApiError(str(e), code="ai_provider_error", status_code=502) from None
        return Response(_clean_draft(v["task"], data))


_DEC = re.compile(r"^\d{1,9}(\.\d{1,4})?$")


def _clean_draft(task: str, data: dict) -> dict:
    """Keep only well-formed fields; bad numbers become 0/1 so the user fixes them in the editor."""
    if task == "client_update":
        return {"message": str(data.get("message") or "")[:4000]}
    lines = []
    for item in (data.get("lines") or [])[:20]:
        if not isinstance(item, dict):
            continue
        desc = str(item.get("description") or "").strip()[:300]
        if not desc:
            continue
        qty = str(item.get("quantity") or "1").strip()
        rate = str(item.get("unitRate") or "0").strip().replace(",", "")
        lines.append({"description": desc, "quantity": qty if _DEC.match(qty) and qty not in ("0", "0.0") else "1",
                      "unitRate": rate if _DEC.match(rate) else "0"})
    return {"lines": lines, "notes": str(data.get("notes") or "")[:2000]}
