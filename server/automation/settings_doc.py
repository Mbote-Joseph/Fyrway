"""Reads ``workspace.settings.automation`` (mirrors ``client/.../domain/automation.ts``).

Anything that leaves the server (email, WhatsApp) is opt-in: missing settings mean "off".
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, time
from zoneinfo import ZoneInfo

from sync.models import SyncRecord

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _time(value, default: time) -> time:
    m = _HHMM.match(value) if isinstance(value, str) else None
    return time(int(m[1]), int(m[2])) if m else default


def _dict(value) -> dict:
    return value if isinstance(value, dict) else {}


@dataclass(frozen=True)
class Automation:
    tz: ZoneInfo
    working_days: tuple[int, ...]
    holidays: tuple[str, ...]
    digest_channels: tuple[str, ...]
    digest_time: time
    digest_frequency: str
    backup_channels: tuple[str, ...]
    backup_time: time
    backup_frequency: str

    def local(self, now: datetime) -> datetime:
        return now.astimezone(self.tz)

    def digest_today(self, day: date) -> bool:
        dow = (day.weekday() + 1) % 7  # 0 = Sunday, as in the app
        if self.digest_frequency == "daily":
            return True
        if self.digest_frequency == "weekly":
            first = 1 if 1 in self.working_days else (self.working_days[0] if self.working_days else 1)
            return dow == first
        return dow in self.working_days and day.isoformat() not in self.holidays


def read(doc: dict) -> Automation:
    s = _dict(doc.get("settings"))
    a = _dict(s.get("automation"))
    morning, backup = _dict(a.get("morning")), _dict(a.get("backup"))
    try:
        tz = ZoneInfo(s.get("timezone") or "UTC")
    except Exception:  # unknown zone, or no tz database on this host
        tz = ZoneInfo("UTC")
    digest = [c for c, key in (("email", "digestEmail"), ("whatsapp", "digestWhatsapp")) if a.get(key) is True]
    send = [c for c in ("email", "whatsapp") if backup.get(c) is True] if backup.get("enabled") is True else []
    freq = morning.get("frequency")
    return Automation(
        tz=tz,
        working_days=tuple(d for d in s.get("workingDays") or [] if isinstance(d, int)),
        holidays=tuple(d for d in s.get("holidays") or [] if isinstance(d, str)),
        digest_channels=tuple(digest),
        digest_time=_time(morning.get("time"), time(8, 0)),
        digest_frequency=freq if freq in ("daily", "weekly") else "working_days",
        backup_channels=tuple(send),
        backup_time=_time(backup.get("time"), time(20, 0)),
        backup_frequency="daily" if backup.get("frequency") == "daily" else "weekly",
    )


def for_workspace(workspace_id) -> Automation:
    rec = SyncRecord.objects.filter(workspace_id=workspace_id, entity="workspace", deleted=False).first()
    return read(rec.data if rec else {})
