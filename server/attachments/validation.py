"""Upload validation: size limit, MIME allow-list, magic-byte sniffing, SHA-256 verify."""

from __future__ import annotations

import codecs
import hashlib

_OOXML = "application/vnd.openxmlformats-officedocument."
#: Any other kind of file (design files, drawings…) is accepted as plain bytes, except programs.
BINARY = "application/octet-stream"
ZIP_TYPES = {"application/zip", _OOXML + "wordprocessingml.document", _OOXML + "spreadsheetml.sheet",
             _OOXML + "presentationml.presentation"}
OLE_TYPES = {"application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"}
TEXT_TYPES = {"text/plain", "text/markdown", "text/csv", "application/json"}
MEDIA_TYPES = {"image/heic", "video/mp4", "video/quicktime", "audio/mpeg", "audio/mp4", "audio/ogg"}
ALLOWED_MIME = {"image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", BINARY,
                *ZIP_TYPES, *OLE_TYPES, *TEXT_TYPES, *MEDIA_TYPES}
#: Windows, Linux and macOS programs.
_PROGRAMS = (b"MZ", b"\x7fELF", b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe",
             b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")


class UploadInvalid(Exception):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


def sniff(head: bytes) -> str | None:
    """Best-effort content type from the first bytes. Text returns 'text/*'."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head.startswith(b"PK\x03\x04"):
        return "application/zip"
    if head.startswith(b"\xd0\xcf\x11\xe0"):
        return "application/ole"
    if head[4:8] == b"ftyp":
        return "media/iso"
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if head.startswith(b"ID3") or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0):
        return "audio/mpeg"
    if b"\x00" in head:
        return None
    try:
        head.decode("utf-8")
    except UnicodeDecodeError as exc:
        # A multi-byte char may be cut at the boundary of the sniff window.
        if exc.start < len(head) - 4:
            return None
    return "text/*"


def is_program(head: bytes) -> bool:
    return head.startswith(_PROGRAMS)


def mime_matches(declared: str, sniffed: str | None) -> bool:
    if declared == BINARY:
        return True
    if sniffed is None:
        return False
    if declared in TEXT_TYPES:
        return sniffed == "text/*"
    if declared in ZIP_TYPES:
        return sniffed == "application/zip"
    if declared in OLE_TYPES:
        return sniffed == "application/ole"
    if declared in ("image/heic", "video/mp4", "video/quicktime", "audio/mp4"):
        return sniffed == "media/iso"
    return declared == sniffed


def validate_and_hash(upload, declared_mime: str, expected_sha256: str, max_bytes: int) -> tuple[str, int]:
    declared_mime = (declared_mime or "").split(";")[0].strip().lower()
    if declared_mime not in ALLOWED_MIME:
        raise UploadInvalid(f"File type {declared_mime or 'unknown'} is not allowed.", "mime_not_allowed")
    if upload.size is None or upload.size <= 0:
        raise UploadInvalid("File is empty.", "empty_file")
    if upload.size > max_bytes:
        raise UploadInvalid(f"File exceeds the {max_bytes // (1024 * 1024)} MB limit.", "file_too_large")
    upload.seek(0)
    head = upload.read(4096)
    if not mime_matches(declared_mime, sniff(head)):
        raise UploadInvalid("File contents do not match the declared type.", "mime_mismatch")
    if is_program(head):
        raise UploadInvalid("Programs can't be shared. Put it in a .zip if you need to.", "mime_not_allowed")
    upload.seek(0)
    digest = hashlib.sha256()
    decoder = codecs.getincrementaldecoder("utf-8")() if declared_mime in TEXT_TYPES else None
    total = 0
    try:
        for chunk in upload.chunks():
            total += len(chunk)
            if total > max_bytes:
                raise UploadInvalid("File exceeds the size limit.", "file_too_large")
            digest.update(chunk)
            if decoder is not None:
                decoder.decode(chunk)
        if decoder is not None:
            decoder.decode(b"", final=True)
    except UnicodeDecodeError as exc:
        raise UploadInvalid("Text files must be UTF-8.", "mime_mismatch") from exc
    sha = digest.hexdigest()
    if not expected_sha256 or sha != expected_sha256.strip().lower():
        raise UploadInvalid("SHA-256 does not match the uploaded bytes.", "sha256_mismatch")
    upload.seek(0)
    return sha, total
