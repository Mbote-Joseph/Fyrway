"""Log redaction. Tokens, passwords, emails and record contents must never reach logs.

The filter renders each record's message, scrubs sensitive patterns, and drops ``args`` so
nothing un-redacted is formatted later. Application code additionally never logs request
bodies or sync ``data`` documents (note bodies, sketches, billing details).
"""

from __future__ import annotations

import logging
import re

REDACTED = "[REDACTED]"

_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # Authorization headers / token values
    (re.compile(r"(?i)\b(authorization|token|bearer)(\s*[:=]?\s*)(token\s+|bearer\s+)?[A-Za-z0-9_\-\.]{8,}"),
     r"\1\2" + REDACTED),
    # key=value or "key": "value" pairs for secret-ish keys
    (re.compile(r"""(?i)(["']?(?:password|passwd|secret|api[_-]?key|token|sig|signature|body|"""
                r"""transcription|note|idempotency[_-]?key)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^"'&\s,}]+)"""),
     r"\1" + REDACTED),
    # Signed URL query params
    (re.compile(r"(?i)([?&](?:sig|token)=)[^&\s]+"), r"\1" + REDACTED),
    # Email addresses
    (re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"), "[EMAIL]"),
]


def redact(text: str) -> str:
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - malformed log call
            message = str(record.msg)
        record.msg = redact(message)
        record.args = None
        # django.request attaches the request; never let formatters dump it.
        if hasattr(record, "request"):
            record.request = None
        return True
