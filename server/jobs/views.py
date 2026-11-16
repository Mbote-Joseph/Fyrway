from __future__ import annotations

from pathlib import Path

from django.conf import settings
from django.core import signing
from django.http import FileResponse
from django.urls import reverse
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError

from .models import Job, JobStatus
from .serializers import JobSerializer

SALT = "fyrway.jobs.export"


class JobDetailView(APIView):
    @extend_schema(tags=["jobs"], responses=JobSerializer, summary="Job status (own jobs only)")
    def get(self, request, job_id):
        job = Job.objects.filter(pk=job_id, created_by=request.user).first()
        if job is None:
            raise ApiError("Job not found.", code="not_found", status_code=404)
        url = None
        if job.status == JobStatus.SUCCEEDED and job.kind == "build_export":
            token = signing.TimestampSigner(salt=SALT).sign_object({"j": job.pk, "u": str(request.user.pk)})
            url = request.build_absolute_uri(reverse("job-download", args=[job.pk])) + f"?sig={token}"
        return Response(JobSerializer(job, context={"download_url": url}).data)


class JobDownloadView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []

    @extend_schema(tags=["jobs"], auth=[], responses={(200, "application/json"): OpenApiTypes.BINARY},
                   parameters=[OpenApiParameter("sig", str, required=True)])
    def get(self, request, job_id):
        try:
            claims = signing.TimestampSigner(salt=SALT).unsign_object(
                request.query_params.get("sig", ""), max_age=settings.ATTACHMENT_LINK_MAX_AGE)
        except signing.BadSignature as exc:
            raise ApiError("Invalid or expired link.", code="link_invalid", status_code=403) from exc
        job = Job.objects.filter(pk=job_id, kind="build_export", status=JobStatus.SUCCEEDED).first()
        if job is None or claims.get("j") != job.pk or str(job.created_by_id) != claims.get("u"):
            raise ApiError("Invalid or expired link.", code="link_invalid", status_code=403)
        path = Path(settings.MEDIA_ROOT) / job.result["path"]
        if not path.exists():
            raise ApiError("Export file expired.", code="not_found", status_code=404)
        resp = FileResponse(open(path, "rb"),  # noqa: SIM115 - FileResponse closes it
                            as_attachment=True, filename=f"fyrway-export-{job.workspace_id}.json",
                            content_type="application/json")
        resp["Cache-Control"] = "private, no-store"
        return resp
