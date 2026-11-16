"""Provider interface for optional AI suggestions.

The server never writes records from suggestions: it only returns proposals that the user
reviews on-device. Provider keys live only in server env (``AI_PROVIDER_API_KEY``) and are
never sent to clients. Plug a real provider in by implementing ``SuggestionProvider`` and
pointing ``AI_PROVIDER_CLASS`` at it.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod

from django.conf import settings
from django.utils.module_loading import import_string


class SuggestionProvider(ABC):
    def __init__(self, api_key: str):
        self._api_key = api_key

    @abstractmethod
    def suggest(self, kind: str, context: str, *, limit: int) -> list[dict]:
        """Return proposals: ``[{"title": str, "detail": str}]``."""


class OutlineStubProvider(SuggestionProvider):
    """Offline placeholder: turns bullet/numbered lines of the context into task proposals.
    Replace with a real provider; no network call is made here."""

    BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+(.+)$")

    def suggest(self, kind: str, context: str, *, limit: int) -> list[dict]:
        out = []
        for line in context.splitlines():
            m = self.BULLET.match(line)
            if m:
                out.append({"title": m.group(1).strip()[:200], "detail": ""})
            if len(out) >= limit:
                break
        return out


def get_provider() -> SuggestionProvider | None:
    key = settings.AI_PROVIDER_API_KEY
    if not key:
        return None
    return import_string(settings.AI_PROVIDER_CLASS)(key)
