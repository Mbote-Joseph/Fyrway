import hashlib
import uuid

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.signing import TimestampSigner
from rest_framework.test import APIClient

from attachments.models import StoredFile
from attachments.signing import SALT

pytestmark = pytest.mark.django_db

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
PDF = b"%PDF-1.7\n%synthetic\n"


def upload(api, ws, content, mime, sha=None, rec_id=None, filename="file.bin"):
    f = SimpleUploadedFile(filename, content, content_type=mime)
    return api.client.post("/api/attachments", {
        "file": f, "id": rec_id or str(uuid.uuid4()), "workspaceId": str(ws),
        "sha256": sha or hashlib.sha256(content).hexdigest(), "mime": mime}, format="multipart")


def test_upload_link_download_roundtrip(owner, workspace):
    resp = upload(owner, workspace.pk, PNG, "image/png", filename="../../etc/passwd.png")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    stored = StoredFile.objects.get(pk=body["id"])
    assert stored.filename == "passwd.png"  # path components stripped
    assert stored.storage_key == f"attachments/{workspace.pk}/{body['id']}"
    link = owner.get(f"/api/attachments/{body['id']}/link")
    assert link.status_code == 200
    url = link.json()["url"]
    anon = APIClient()
    dl = anon.get(url.replace("http://testserver", ""))
    assert dl.status_code == 200
    assert b"".join(dl.streaming_content) == PNG
    assert dl["Cache-Control"] == "private, no-store" and dl["X-Content-Type-Options"] == "nosniff"
    # Idempotent re-upload of identical bytes
    again = upload(owner, workspace.pk, PNG, "image/png", rec_id=body["id"])
    assert again.status_code == 200


@pytest.mark.parametrize("content,mime,code,err", [
    (PNG, "application/x-msdownload", 415, "mime_not_allowed"),
    (PDF, "image/png", 415, "mime_mismatch"),
    (b"MZ\x90\x00binary", "text/plain", 415, "mime_mismatch"),
    (b"\xff\xfe\xfa invalid utf8 \xc3\x28", "text/plain", 415, "mime_mismatch"),
])
def test_rejects_disallowed_or_mismatched_types(owner, workspace, content, mime, code, err):
    resp = upload(owner, workspace.pk, content, mime)
    assert resp.status_code == code, resp.content
    assert resp.json()["error"]["code"] == err
    assert StoredFile.objects.count() == 0


def test_rejects_sha_mismatch_and_oversize(owner, workspace, settings):
    resp = upload(owner, workspace.pk, PDF, "application/pdf", sha="0" * 64)
    assert resp.status_code == 422 and resp.json()["error"]["code"] == "sha256_mismatch"
    settings.ATTACHMENT_MAX_BYTES = 10
    resp = upload(owner, workspace.pk, PDF, "application/pdf")
    assert resp.status_code == 413 and resp.json()["error"]["code"] == "file_too_large"


def test_default_limit_is_25_mb(settings):
    assert settings.ATTACHMENT_MAX_BYTES == 25 * 1024 * 1024


def test_text_and_docx_accepted(owner, workspace):
    assert upload(owner, workspace.pk, "Résumé notes\n".encode(), "text/markdown").status_code == 201
    docx = b"PK\x03\x04" + b"\x14\x00" * 20
    mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    assert upload(owner, workspace.pk, docx, mime).status_code == 201


@pytest.mark.parametrize("content,mime", [
    (b"PK\x03\x04" + b"\x14\x00" * 20, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    (b"PK\x03\x04" + b"\x14\x00" * 20, "application/zip"),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 20, "application/msword"),
    (b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 20, "video/mp4"),
    (b"8BPS\x00\x01" + b"\x00" * 20, "application/octet-stream"),
    (b'{"a": 1}', "application/json"),
])
def test_common_work_files_accepted(owner, workspace, content, mime):
    assert upload(owner, workspace.pk, content, mime).status_code == 201


@pytest.mark.parametrize("magic", [b"MZ\x90\x00", b"\x7fELF", b"\xcf\xfa\xed\xfe"])
def test_programs_are_refused_under_any_type(owner, workspace, magic):
    resp = upload(owner, workspace.pk, magic + b"\x00" * 20, "application/octet-stream")
    assert resp.status_code == 415 and resp.json()["error"]["code"] == "mime_not_allowed"


def test_members_can_open_each_others_files(owner, workspace, add_member):
    body = upload(owner, workspace.pk, PDF, "application/pdf").json()
    viewer = add_member(workspace, "viewer")
    url = viewer.get(f"/api/attachments/{body['id']}/link").json()["url"]
    assert APIClient().get(url.replace("http://testserver", "")).status_code == 200


def test_object_level_access(owner, workspace, make_user, api_for, add_member):
    body = upload(owner, workspace.pk, PDF, "application/pdf").json()
    stranger = api_for(make_user())
    assert stranger.get(f"/api/attachments/{body['id']}/link").status_code == 404
    assert stranger.get(f"/api/attachments/{body['id']}").status_code == 404
    assert upload(stranger, workspace.pk, PDF, "application/pdf").status_code == 404
    viewer = add_member(workspace, "viewer")
    assert viewer.get(f"/api/attachments/{body['id']}/link").status_code == 200
    assert upload(viewer, workspace.pk, PDF, "application/pdf").status_code == 403
    assert viewer.delete(f"/api/attachments/{body['id']}").status_code == 403


def test_links_expire_and_are_bound_to_file_and_member(owner, workspace, add_member, monkeypatch):
    body = upload(owner, workspace.pk, PDF, "application/pdf").json()
    other = upload(owner, workspace.pk, PNG, "image/png").json()
    c = APIClient()
    url = owner.get(f"/api/attachments/{body['id']}/link").json()["url"].replace("http://testserver", "")
    sig = url.split("sig=")[1]
    # Wrong file id with a valid signature
    assert c.get(f"/api/attachments/{other['id']}/download?sig={sig}").status_code == 403
    # Tampered signature
    assert c.get(url[:-2] + "xx").status_code == 403
    # Expired (> 10 minutes)
    import time as time_mod

    real = time_mod.time
    monkeypatch.setattr("django.core.signing.time.time", lambda: real() + 601)
    resp = c.get(url)
    assert resp.status_code == 403 and resp.json()["error"]["code"] == "link_expired"
    monkeypatch.setattr("django.core.signing.time.time", real)
    # Member removed after link creation -> link stops working
    viewer = add_member(workspace, "viewer")
    vurl = viewer.get(f"/api/attachments/{body['id']}/link").json()["url"].replace("http://testserver", "")
    assert c.get(vurl).status_code == 200
    viewer.user.memberships.all().delete()
    assert c.get(vurl).status_code == 403
    # A forged token for a non-member is rejected
    forged = TimestampSigner(salt=SALT).sign_object({"f": body["id"], "u": str(uuid.uuid4())})
    assert c.get(f"/api/attachments/{body['id']}/download?sig={forged}").status_code == 403


def test_delete_removes_bytes(owner, workspace, settings):
    from pathlib import Path

    body = upload(owner, workspace.pk, PDF, "application/pdf").json()
    path = Path(settings.MEDIA_ROOT) / body["remoteKey"]
    assert path.exists()
    assert owner.delete(f"/api/attachments/{body['id']}").status_code == 204
    assert not path.exists()
    assert owner.get(f"/api/attachments/{body['id']}/link").status_code == 404
