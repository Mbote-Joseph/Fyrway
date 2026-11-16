from __future__ import annotations

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.http import JsonResponse
from django.views.decorators.http import require_GET
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from workspaces.access import require_role
from workspaces.models import Role

from .export import build_export


@require_GET
def healthz(request):
    """Liveness: the process is up. No dependencies checked."""
    return JsonResponse({"status": "ok"})


@require_GET
def readyz(request):
    """Readiness: database reachable and every migration applied."""
    checks = {}
    try:
        with connection.cursor() as cur:
            cur.execute("SELECT 1")
            cur.fetchone()
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "unavailable"
        return JsonResponse({"status": "unavailable", "checks": checks}, status=503)
    try:
        executor = MigrationExecutor(connection)
        pending = executor.migration_plan(executor.loader.graph.leaf_nodes())
        checks["migrations"] = "ok" if not pending else f"{len(pending)} pending"
    except Exception:
        checks["migrations"] = "error"
        pending = True
    ok = checks["migrations"] == "ok"
    return JsonResponse({"status": "ok" if ok else "unavailable", "checks": checks}, status=200 if ok else 503)


class ExportSerializer(serializers.Serializer):
    format = serializers.CharField()
    formatVersion = serializers.IntegerField()
    exportedAt = serializers.DateTimeField()
    workspace = serializers.JSONField()
    members = serializers.ListField(child=serializers.JSONField())
    records = serializers.ListField(child=serializers.JSONField())
    invoiceAudit = serializers.ListField(child=serializers.JSONField())
    attachments = serializers.ListField(child=serializers.JSONField())


class ExportJobSerializer(serializers.Serializer):
    jobId = serializers.IntegerField()
    status = serializers.CharField()


class WorkspaceExportView(APIView):
    @extend_schema(tags=["workspaces"], responses=ExportSerializer, summary="Export workspace data (owner)",
                   description="Every synced record (including tombstones), members, invoice audit trail and "
                               "attachment metadata as one JSON document.")
    def get(self, request, workspace_id):
        require_role(request.user, workspace_id, Role.OWNER)
        response = Response(build_export(workspace_id))
        response["Content-Disposition"] = f'attachment; filename="fyrway-export-{workspace_id}.json"'
        response["Cache-Control"] = "private, no-store"
        return response

    @extend_schema(tags=["workspaces"], request=None, responses={202: ExportJobSerializer},
                   summary="Build the export bundle in the background (owner)",
                   description="Poll GET /api/jobs/{jobId}; when succeeded it carries a 10-minute signed download URL.")
    def post(self, request, workspace_id):
        m = require_role(request.user, workspace_id, Role.OWNER)
        from jobs.queue import enqueue

        job = enqueue("build_export", {"workspaceId": str(workspace_id)}, workspace=m.workspace,
                      created_by=request.user, max_attempts=3)
        return Response({"jobId": job.pk, "status": job.status}, status=status.HTTP_202_ACCEPTED)
