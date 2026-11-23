"""Outgoing channels. Email uses Django's SMTP settings; WhatsApp uses Meta's WhatsApp Cloud API.

Recipients are never taken from synced data: messages only ever go to the workspace owner's
account email and account phone number. WhatsApp also needs the owner's email in
``WHATSAPP_ALLOWED_EMAILS`` because the operator pays for those messages.
"""

from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
import uuid

from django.conf import settings
from django.core.mail import EmailMessage

logger = logging.getLogger("fyrway.automation")

GRAPH = "https://graph.facebook.com"
_E164 = re.compile(r"^\+[1-9]\d{7,14}$")


class ChannelError(Exception):
    """Safe to show to the workspace owner (never contains credentials)."""


# ---------------------------------------------------------------- email

def email_available() -> bool:
    return bool(settings.EMAIL_HOST)


def send_email(to: str, subject: str, body: str, attachment: tuple[str, bytes, str] | None = None) -> None:
    if not email_available():
        raise ChannelError("Email isn't set up on this server yet.")
    msg = EmailMessage(subject=subject.replace("\n", " ")[:200], body=body, to=[to])
    if attachment:
        msg.attach(*attachment)
    try:
        msg.send()
    except Exception as exc:
        logger.warning("email failed: %s", type(exc).__name__)
        raise ChannelError("The email could not be sent. Check the server's email settings.") from exc


# ---------------------------------------------------------------- WhatsApp

def phone_of(user) -> str:
    phone = re.sub(r"[\s()\-]", "", user.phone or "")
    return phone if _E164.match(phone) else ""


def whatsapp_reason(user) -> str:
    """Why WhatsApp can't be used for this person ('' = it can)."""
    if not (settings.WHATSAPP_TOKEN and settings.WHATSAPP_PHONE_NUMBER_ID):
        return "automatic WhatsApp isn't set up on your server yet"
    if user.email.lower() not in settings.WHATSAPP_ALLOWED_EMAILS:
        return "automatic WhatsApp isn't turned on for your account"
    if not phone_of(user):
        return "add your phone number with its country code in Settings → Account"
    return ""


def _graph(path: str, body: bytes, content_type: str) -> dict:
    url = f"{GRAPH}/{settings.WHATSAPP_API_VERSION}/{settings.WHATSAPP_PHONE_NUMBER_ID}/{path}"
    req = urllib.request.Request(url, data=body, method="POST", headers={  # noqa: S310 - fixed https host
        "Authorization": f"Bearer {settings.WHATSAPP_TOKEN}", "Content-Type": content_type})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - fixed https host
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        try:
            err = json.loads(exc.read()).get("error", {})
        except (ValueError, AttributeError):
            err = {}
        code = err.get("code")
        logger.warning("whatsapp failed status=%s code=%s", exc.code, code)
        if code in (131047, 131051):
            raise ChannelError("WhatsApp needs an approved template, or a message from you in the last 24 hours.") \
                from exc
        if code == 190 or exc.code == 401:
            raise ChannelError("The WhatsApp access token on the server has expired.") from exc
        raise ChannelError(f"WhatsApp refused the message (code {code or exc.code}).") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        logger.warning("whatsapp unreachable: %s", type(exc).__name__)
        raise ChannelError("WhatsApp could not be reached.") from exc


def _message(payload: dict) -> dict:
    return _graph("messages", json.dumps({"messaging_product": "whatsapp", **payload}).encode(), "application/json")


def one_line(text: str, limit: int = 900) -> str:
    """Template parameters can't contain line breaks, tabs or runs of spaces."""
    flat = re.sub(r"\s+", " ", re.sub(r"\s*\n+\s*", " | ", text.strip())).strip()
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


def _template(to: str, name: str, components: list[dict]) -> dict:
    return _message({"to": to.lstrip("+"), "type": "template", "template": {
        "name": name, "language": {"code": settings.WHATSAPP_TEMPLATE_LANGUAGE}, "components": components}})


def send_whatsapp_text(to: str, text: str) -> None:
    if settings.WHATSAPP_TEMPLATE_DIGEST:
        _template(to, settings.WHATSAPP_TEMPLATE_DIGEST, [
            {"type": "body", "parameters": [{"type": "text", "text": one_line(text)}]}])
        return
    _message({"to": to.lstrip("+"), "type": "text", "text": {"body": text[:4000], "preview_url": False}})


def upload_media(name: str, data: bytes, mime: str) -> str:
    boundary = uuid.uuid4().hex
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="messaging_product"\r\n\r\nwhatsapp\r\n'.encode(),
        f'--{boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\n{mime}\r\n'.encode(),
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n".encode(), data, f"\r\n--{boundary}--\r\n".encode(),
    ]
    media = _graph("media", b"".join(parts), f"multipart/form-data; boundary={boundary}")
    if not media.get("id"):
        raise ChannelError("WhatsApp did not accept the file.")
    return media["id"]


def send_whatsapp_document(to: str, name: str, data: bytes, caption: str) -> None:
    # WhatsApp accepts plain text but not .json, so the backup travels as a text file.
    media_id = upload_media(name, data, "text/plain")
    document = {"id": media_id, "filename": name}
    if settings.WHATSAPP_TEMPLATE_BACKUP:
        _template(to, settings.WHATSAPP_TEMPLATE_BACKUP, [
            {"type": "header", "parameters": [{"type": "document", "document": document}]},
            {"type": "body", "parameters": [{"type": "text", "text": one_line(caption)}]}])
        return
    _message({"to": to.lstrip("+"), "type": "document", "document": {**document, "caption": caption[:1000]}})
