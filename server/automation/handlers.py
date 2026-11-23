"""Delivery of plans and backups, and the jobs that run them on schedule."""

from __future__ import annotations

from datetime import timedelta

from django.utils import timezone

from jobs.queue import register

from . import channels, content
from .settings_doc import for_workspace

#: Digests and backups have a channel each, so retrying one never repeats the other.
DIGEST, BACKUP = "send_digest", "send_backup"
KINDS = {"digest": DIGEST, "backup": BACKUP}


def _check(channel: str, user) -> None:
    if channel == "whatsapp":
        reason = channels.whatsapp_reason(user)
        if reason:
            raise channels.ChannelError(f"WhatsApp: {reason}.")
    elif channel != "email":
        raise channels.ChannelError("Unknown channel.")


def deliver(workspace, kind: str, channel: str) -> dict:
    owner = workspace.owner
    _check(channel, owner)
    now = for_workspace(workspace.pk).local(timezone.now())
    name = owner.first_name.strip() or owner.name.strip().split(" ")[0]
    if kind == "digest":
        made = content.digest(workspace.pk, now, name)
        if made is None:
            return {"sent": False, "reason": "nothing to report"}
        subject, text = made
        if channel == "email":
            channels.send_email(owner.email, subject, text.replace("*", ""))
        else:
            channels.send_whatsapp_text(channels.phone_of(owner), text)
        return {"sent": True}
    hello = f"{content.salutation(now.hour, bool(name))}{' ' + name if name else ''},"
    how = "To recover: in Fyrway open Settings → Data → Restore from backup and choose this file."
    title = f"Fyrway backup of {workspace.name}, {now.day} {now:%b %Y}"
    if channel == "email":
        fname, data, mime = content.backup_file(workspace, now)
        channels.send_email(owner.email, title, f"{hello}\n\nYour {title} is attached.\n\n{how}\n\n"
                            "It holds client and billing details, so keep it private.\n", (fname, data, mime))
    else:
        # Text files can be sent uncompressed up to 100 MB.
        fname, data, _ = content.backup_file(workspace, now, compress_above=10**9)
        channels.send_whatsapp_document(channels.phone_of(owner), fname.replace(".json", ".txt"), data,
                                        f"{hello} your {title}. {how}")
    return {"sent": True, "bytes": len(data)}


def _run(job, kind: str) -> dict:
    from workspaces.models import Workspace

    ws = Workspace.objects.select_related("owner").get(pk=job.payload["workspaceId"])
    cfg = for_workspace(ws.pk)
    wanted = cfg.digest_channels if kind == "digest" else cfg.backup_channels
    if not ws.owner.is_active or job.payload["channel"] not in wanted:
        return {"sent": False, "reason": "turned off"}
    if kind == "digest" and job.created_at < timezone.now() - timedelta(hours=6):
        return {"sent": False, "reason": "too late"}
    return deliver(ws, kind, job.payload["channel"])


@register(DIGEST)
def send_digest(job):
    return _run(job, "digest")


@register(BACKUP)
def send_backup(job):
    return _run(job, "backup")
