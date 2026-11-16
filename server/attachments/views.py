from __future__ import annotations

import logging
import os
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core import signing
from django.http import FileResponse
from django.urls import reverse
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from core.errors import ApiError
from workspaces.access import get_membership, require_role
from workspaces.models import Role

from .models import StoredFile
from .serializers import LinkSerializer, StoredFileSerializer, UploadSerializer
from .signing import make_token, read_token
from .validation import UploadInvalid, validate_and_hash

logger = logging.getLogger("fyrway.attachments")


def _path(key: str) -> Path:
    root = Path(settings.MEDIA_ROOT).resolve()
    path = (root / key).resolve()
    if root not in path.parents:
        raise ApiError("Invalid storage key.", code="invalid_key", status_code=400)
    return path


class UploadView(APIView):
    parser_classes = [MultiPartParser]
    throttle_scope = "upload"

    @extend_schema(tags=["attachments"], request={"multipart/form-data": UploadSerializer},
                   responses={200: StoredFileSerializer, 201: StoredFileSerializer},
                   summary="Upload attachment bytes (≤ 25 MB, allow-listed types, SHA-256 verified)")
    def post(self, request):
        ser = UploadSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        v = ser.validated_data
        membership = require_role(request.user, v["workspaceId"], Role.EDITOR)
        upload = v["file"]
        existing = StoredFile.objects.filter(pk=v["id"]).first()
        if existing is not None:
            if existing.workspace_id != membership.workspace_id:
                raise ApiError("Attachment id belongs to another workspace.", code="conflict", status_code=409)
            if existing.sha256 == v["sha256"].lower() and not existing.deleted:
                return Response(StoredFileSerializer(existing).data, status=status.HTTP_200_OK)
            raise ApiError("Attachment bytes are immutable; upload a new attachment id.", code="conflict",
                           status_code=409)
        declared = v.get("mime") or upload.content_type or ""
        try:
            sha, size = validate_and_hash(upload, declared, v["sha256"], settings.ATTACHMENT_MAX_BYTES)
        except UploadInvalid as exc:
            code = 413 if exc.code == "file_too_large" else 415 if exc.code.startswith("mime") else 422
            raise ApiError(str(exc), code=exc.code, status_code=code) from exc

        key = f"attachments/{membership.workspace_id}/{v['id']}"
        path = _path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        with open(tmp, "wb") as fh:
            for chunk in upload.chunks():
                fh.write(chunk)
        os.chmod(tmp, settings.FILE_UPLOAD_PERMISSIONS)
        os.replace(tmp, path)
        try:
            stored = StoredFile.objects.create(
                id=v["id"], workspace_id=membership.workspace_id, uploaded_by=request.user,
                filename=os.path.basename(v.get("filename") or upload.name or "file")[:255],
                mime=declared.split(";")[0].strip().lower(), size=size, sha256=sha, storage_key=key)
        except Exception:
            path.unlink(missing_ok=True)
            raise
        logger.info("attachment stored id=%s size=%d", stored.pk, size)
        return Response(StoredFileSerializer(stored).data, status=status.HTTP_201_CREATED)


class AttachmentDetailView(APIView):
    def _get(self, request, file_id, minimum) -> StoredFile:
        stored = StoredFile.objects.filter(pk=file_id, deleted=False).first()
        if stored is None:
            raise ApiError("Attachment not found.", code="not_found", status_code=404)
        require_role(request.user, stored.workspace_id, minimum)
        return stored

    @extend_schema(tags=["attachments"], responses=StoredFileSerializer)
    def get(self, request, file_id):
        return Response(StoredFileSerializer(self._get(request, file_id, Role.VIEWER)).data)

    @extend_schema(tags=["attachments"], responses={204: None})
    def delete(self, request, file_id):
        stored = self._get(request, file_id, Role.EDITOR)
        stored.deleted = True
        stored.save(update_fields=["deleted"])
        _path(stored.storage_key).unlink(missing_ok=True)
        return Response(status=status.HTTP_204_NO_CONTENT)


class AttachmentLinkView(AttachmentDetailView):
    @extend_schema(tags=["attachments"], responses=LinkSerializer,
                   summary="Create a signed download link valid for 10 minutes")
    def get(self, request, file_id):
        stored = self._get(request, file_id, Role.VIEWER)
        token = make_token(stored.pk, request.user.pk)
        url = request.build_absolute_uri(reverse("attachment-download", args=[stored.pk])) + f"?sig={token}"
        expires = timezone.now() + timedelta(seconds=settings.ATTACHMENT_LINK_MAX_AGE)
        return Response({"url": url, "expiresAt": expires})


class AttachmentDownloadView(APIView):
    """The signed link is the credential; membership is re-checked for the signing user."""

    permission_classes = [AllowAny]
    authentication_classes: list = []

    @extend_schema(tags=["attachments"], auth=[], responses={(200, "application/octet-stream"): OpenApiTypes.BINARY},
                   parameters=[OpenApiParameter("sig", str, required=True)])
    def get(self, request, file_id):
        token = request.query_params.get("sig", "")
        try:
            claims = read_token(token)
        except signing.SignatureExpired as exc:
            raise ApiError("Download link expired.", code="link_expired", status_code=403) from exc
        except signing.BadSignature as exc:
            raise ApiError("Invalid download link.", code="link_invalid", status_code=403) from exc
        if claims.get("f") != str(file_id):
            raise ApiError("Invalid download link.", code="link_invalid", status_code=403)
        stored = StoredFile.objects.filter(pk=file_id, deleted=False).first()
        if stored is None:
            raise ApiError("Attachment not found.", code="not_found", status_code=404)
        from accounts.models import User

        user = User.objects.filter(pk=claims.get("u"), is_active=True).first()
        if user is None or get_membership(user, stored.workspace_id) is None:
            raise ApiError("Invalid download link.", code="link_invalid", status_code=403)
        path = _path(stored.storage_key)
        if not path.exists():
            raise ApiError("Attachment bytes are missing.", code="not_found", status_code=404)
        response = FileResponse(open(path, "rb"), as_attachment=True,  # noqa: SIM115 - FileResponse closes it
                                filename=stored.filename,
                                content_type=stored.mime)
        response["Cache-Control"] = "private, no-store"
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "default-src 'none'; sandbox"
        return response
