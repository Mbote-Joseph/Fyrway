"""Suggestion shape shared by every provider, plus server-side validation.

A suggestion is a *proposal* for the client to show in a reviewable diff. The server never writes
records from it. Every provider result passes through :func:`normalize_suggestions`, which drops
items that do not match the contract (so a misbehaving provider can never smuggle malformed data
to clients) and adds the legacy ``title``/``detail`` fields older clients read.

Normalized item::

    {"kind": "requirement" | "task" | "estimate" | "dependency",
     "title": str, "detail": str,              # legacy, always present
     "proposed": {...kind-specific fields...},
     "rationale": str, "assumptions": [str]}
"""

from __future__ import annotations

from typing import Any

KINDS = ("requirement", "task", "estimate", "dependency")
PRIORITIES = ("must", "should", "could", "wont")
DEPENDENCY_TYPES = ("FS", "SS", "FF", "SF")

MAX_TITLE = 200
MAX_DESCRIPTION = 2000
MAX_CRITERIA = 10
MAX_CRITERION = 500
MAX_ASSUMPTIONS = 10
MAX_ASSUMPTION = 300
MAX_RATIONALE = 1000
MAX_ESTIMATE_MINUTES = 100_000  # ~208 working days; anything larger is not a task estimate
MAX_LAG_DAYS = 999

# JSON Schema the model's output is constrained to (structured outputs). Numeric ranges and
# string lengths are not expressible there, so they are enforced in ``normalize_suggestions``.
_ITEM_COMMON = {
    "rationale": {"type": "string", "description": "Why this is proposed, citing the project text."},
    "assumptions": {"type": "array", "items": {"type": "string"},
                    "description": "Anything assumed that the project text does not state."},
}
OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "requirements": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "description": {"type": "string"},
                    "priority": {"type": "string", "enum": list(PRIORITIES)},
                    "acceptanceCriteria": {"type": "array", "items": {"type": "string"}},
                    **_ITEM_COMMON,
                },
                "required": ["title", "description", "priority", "acceptanceCriteria", "rationale", "assumptions"],
                "additionalProperties": False,
            },
        },
        "tasks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "estimateMinutes": {"type": "integer", "description": "Effort in minutes, if it can be estimated."},
                    "requirementRef": {"type": "string", "description": "REQ-nnn this task delivers, if any."},
                    **_ITEM_COMMON,
                },
                "required": ["title", "rationale", "assumptions"],
                "additionalProperties": False,
            },
        },
        "estimates": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "taskTitle": {"type": "string", "description": "Exact title of an existing task."},
                    "estimateMinutes": {"type": "integer"},
                    **_ITEM_COMMON,
                },
                "required": ["taskTitle", "estimateMinutes", "rationale", "assumptions"],
                "additionalProperties": False,
            },
        },
        "dependencies": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "predecessorTitle": {"type": "string", "description": "Exact title of an existing task."},
                    "successorTitle": {"type": "string", "description": "Exact title of an existing task."},
                    "type": {"type": "string", "enum": list(DEPENDENCY_TYPES)},
                    "lagDays": {"type": "integer"},
                    **_ITEM_COMMON,
                },
                "required": ["predecessorTitle", "successorTitle", "type", "lagDays", "rationale", "assumptions"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["requirements", "tasks", "estimates", "dependencies"],
    "additionalProperties": False,
}


class Invalid(ValueError):
    pass


def _text(value: Any, limit: int, *, required: bool = True) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise Invalid("not a string")
    value = " ".join(value.split())
    if required and not value:
        raise Invalid("empty")
    if len(value) > limit:
        raise Invalid("too long")
    return value


def _text_list(value: Any, max_items: int, limit: int) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > max_items:
        raise Invalid("bad list")
    return [_text(v, limit) for v in value]


def _int(value: Any, lo: int, hi: int) -> int:
    # bool is an int subclass; reject it explicitly.
    if isinstance(value, bool) or not isinstance(value, int) or not lo <= value <= hi:
        raise Invalid("bad integer")
    return value


def _optional_int(value: Any, lo: int, hi: int) -> int | None:
    return None if value is None else _int(value, lo, hi)


def _one(item: dict) -> dict:
    kind = item.get("kind")
    if kind not in KINDS:
        raise Invalid("unknown kind")
    p = item.get("proposed")
    if not isinstance(p, dict):
        raise Invalid("proposed missing")
    rationale = _text(item.get("rationale"), MAX_RATIONALE, required=False)
    assumptions = _text_list(item.get("assumptions"), MAX_ASSUMPTIONS, MAX_ASSUMPTION)

    if kind == "requirement":
        priority = p.get("priority", "should")
        if priority not in PRIORITIES:
            raise Invalid("bad priority")
        proposed = {
            "title": _text(p.get("title"), MAX_TITLE),
            "description": _text(p.get("description"), MAX_DESCRIPTION, required=False),
            "priority": priority,
            "acceptanceCriteria": _text_list(p.get("acceptanceCriteria"), MAX_CRITERIA, MAX_CRITERION),
        }
        title, detail = proposed["title"], proposed["description"]
    elif kind == "task":
        proposed = {
            "title": _text(p.get("title"), MAX_TITLE),
            "estimateMinutes": _optional_int(p.get("estimateMinutes"), 1, MAX_ESTIMATE_MINUTES),
            "requirementRef": _text(p.get("requirementRef"), 50, required=False) or None,
        }
        title, detail = proposed["title"], rationale
    elif kind == "estimate":
        proposed = {
            "taskTitle": _text(p.get("taskTitle"), MAX_TITLE),
            "estimateMinutes": _int(p.get("estimateMinutes"), 1, MAX_ESTIMATE_MINUTES),
        }
        title, detail = f"Estimate: {proposed['taskTitle']}", rationale
    else:
        dep_type = p.get("type", "FS")
        if dep_type not in DEPENDENCY_TYPES:
            raise Invalid("bad dependency type")
        proposed = {
            "predecessorTitle": _text(p.get("predecessorTitle"), MAX_TITLE),
            "successorTitle": _text(p.get("successorTitle"), MAX_TITLE),
            "type": dep_type,
            "lagDays": _int(p.get("lagDays", 0), -MAX_LAG_DAYS, MAX_LAG_DAYS),
        }
        if proposed["predecessorTitle"].casefold() == proposed["successorTitle"].casefold():
            raise Invalid("self dependency")
        title, detail = f"{proposed['predecessorTitle']} → {proposed['successorTitle']}", rationale

    return {"kind": kind, "title": title, "detail": detail, "proposed": proposed,
            "rationale": rationale, "assumptions": assumptions}


def _legacy(item: dict, request_kind: str) -> dict:
    """Map an old-style ``{"title", "detail"}`` provider item onto the current shape."""
    if "kind" in item or "title" not in item:
        return item
    if request_kind == "requirements":
        proposed = {"title": item.get("title"), "description": item.get("detail") or ""}
        return {"kind": "requirement", "proposed": proposed, "rationale": "", "assumptions": []}
    return {"kind": "task", "proposed": {"title": item.get("title")}, "rationale": item.get("detail") or "",
            "assumptions": []}


def normalize_suggestions(items: Any, *, request_kind: str, limit: int) -> tuple[list[dict], int]:
    """Validate provider output. Returns ``(valid_items[:limit], dropped_count)``."""
    if not isinstance(items, list):
        return [], 0
    out: list[dict] = []
    dropped = 0
    for raw in items:
        try:
            if not isinstance(raw, dict):
                raise Invalid("not an object")
            out.append(_one(_legacy(raw, request_kind)))
        except Invalid:
            dropped += 1
    return out[:limit], dropped


def flatten_model_output(data: Any) -> list[Any]:
    """Turn the model's grouped JSON (``OUTPUT_SCHEMA``) into a flat list of raw items."""
    if not isinstance(data, dict):
        return []
    groups = (("requirements", "requirement"), ("tasks", "task"), ("estimates", "estimate"),
              ("dependencies", "dependency"))
    flat: list[Any] = []
    for key, kind in groups:
        entries = data.get(key)
        if not isinstance(entries, list):
            continue
        for e in entries:
            if not isinstance(e, dict):
                flat.append(e)  # counted as dropped by normalize_suggestions
                continue
            proposed = {k: v for k, v in e.items() if k not in ("rationale", "assumptions")}
            flat.append({"kind": kind, "proposed": proposed, "rationale": e.get("rationale"),
                         "assumptions": e.get("assumptions")})
    return flat
