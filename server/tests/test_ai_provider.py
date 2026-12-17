"""AnthropicProvider + suggestion validation. The SDK client is mocked: no network, no real key."""

from __future__ import annotations

import json
import logging
from types import SimpleNamespace
from unittest import mock

import anthropic
import httpx2
import pytest

from ai import providers
from ai.providers import AnthropicProvider, ProviderError
from ai.schema import OUTPUT_SCHEMA, normalize_suggestions

pytestmark = pytest.mark.django_db

KEY = "sk-ant-test-secret-key-0123456789"
SECRET_TEXT = "Project Nightingale confidential brief"
ANTHROPIC_CLASS = "ai.providers.AnthropicProvider"

GOOD_OUTPUT = {
    "requirements": [
        {"title": "Customers can reset their password", "description": "Self-service reset by email.",
         "priority": "must", "acceptanceCriteria": ["Link expires after 1 hour"],
         "rationale": "Brief mentions account self-service.", "assumptions": ["Email is verified"]},
        {"title": "Bad priority", "description": "", "priority": "urgent", "acceptanceCriteria": [],
         "rationale": "", "assumptions": []},
    ],
    "tasks": [
        {"title": "Build reset email template", "estimateMinutes": 90, "requirementRef": "REQ-003",
         "rationale": "Needed for the reset flow.", "assumptions": []},
        {"title": "   ", "rationale": "", "assumptions": []},
    ],
    "estimates": [
        {"taskTitle": "Design login page", "estimateMinutes": 240, "rationale": "Two screens.", "assumptions": []},
        {"taskTitle": "Design login page", "estimateMinutes": -5, "rationale": "", "assumptions": []},
    ],
    "dependencies": [
        {"predecessorTitle": "Design login page", "successorTitle": "Build login page", "type": "FS",
         "lagDays": 1, "rationale": "Build after design.", "assumptions": []},
        {"predecessorTitle": "A", "successorTitle": "a", "type": "FS", "lagDays": 0, "rationale": "",
         "assumptions": []},
        {"predecessorTitle": "A", "successorTitle": "B", "type": "XX", "lagDays": 0, "rationale": "",
         "assumptions": []},
    ],
}


def _message(payload, stop_reason="end_turn"):
    text = payload if isinstance(payload, str) else json.dumps(payload)
    return SimpleNamespace(
        content=[SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=text)],
        stop_reason=stop_reason, _request_id="req_test",
    )


def _fake_client(result=None, exc=None):
    create = mock.Mock(side_effect=exc) if exc else mock.Mock(return_value=result)
    client = SimpleNamespace(messages=SimpleNamespace(create=mock.Mock(side_effect=AssertionError)),
                             beta=SimpleNamespace(messages=SimpleNamespace(create=create)))
    return client, create


@pytest.fixture
def use_anthropic(settings, monkeypatch):
    """Configure AnthropicProvider and route its SDK client to a fake."""
    settings.AI_PROVIDER_API_KEY = KEY
    settings.AI_PROVIDER_CLASS = ANTHROPIC_CLASS
    for name in ("AI_MODEL", "AI_EFFORT", "AI_TIMEOUT_SECONDS", "AI_MAX_TOKENS"):
        monkeypatch.delenv(name, raising=False)
    holder = {}

    def install(result=None, exc=None):
        client, create = _fake_client(result, exc)
        holder["create"] = create
        monkeypatch.setattr(AnthropicProvider, "_get_client", lambda self: client)
        return create

    return install


def _status_error(cls, status):
    resp = httpx2.Response(status, request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages"),
                           headers={"request-id": "req_err"})
    return cls(f"error echoing {SECRET_TEXT}", response=resp, body=None)


def _suggest(api, workspace, **over):
    body = {"workspaceId": str(workspace.pk), "kind": "plan", "context": f"{SECRET_TEXT}\n- Design login page",
            "limit": 20, **over}
    return api.post("/api/ai/suggest", body)


def test_schema_valid_output_is_parsed_and_invalid_items_dropped(owner, workspace, use_anthropic):
    create = use_anthropic(_message(GOOD_OUTPUT))
    resp = _suggest(owner, workspace)
    assert resp.status_code == 200, resp.content
    body = resp.json()
    assert body["proposalOnly"] is True
    assert body["dropped"] == 5
    got = [(s["kind"], s["title"]) for s in body["suggestions"]]
    assert got == [
        ("requirement", "Customers can reset their password"),
        ("task", "Build reset email template"),
        ("estimate", "Estimate: Design login page"),
        ("dependency", "Design login page → Build login page"),
    ]
    req, task, est, dep = body["suggestions"]
    assert req["proposed"] == {"title": "Customers can reset their password",
                               "description": "Self-service reset by email.", "priority": "must",
                               "acceptanceCriteria": ["Link expires after 1 hour"]}
    assert req["detail"] == "Self-service reset by email."  # legacy field kept
    assert req["assumptions"] == ["Email is verified"] and req["rationale"].startswith("Brief")
    assert task["proposed"] == {"title": "Build reset email template", "estimateMinutes": 90,
                                "requirementRef": "REQ-003"}
    assert est["proposed"] == {"taskTitle": "Design login page", "estimateMinutes": 240}
    assert dep["proposed"] == {"predecessorTitle": "Design login page", "successorTitle": "Build login page",
                               "type": "FS", "lagDays": 1}

    # Request shape: structured output schema, bounded tokens, default model, fallback, project text as data.
    kwargs = create.call_args.kwargs
    assert kwargs["model"] == "claude-opus-5-5"
    assert kwargs["output_config"]["format"] == {"type": "json_schema", "schema": OUTPUT_SCHEMA}
    assert kwargs["output_config"]["effort"] == "low"
    assert kwargs["max_tokens"] == 8000
    assert kwargs["fallbacks"] == "default" and kwargs["betas"] == ["server-side-fallback-2026-07-01"]
    assert "thinking" not in kwargs and "temperature" not in kwargs
    assert "<project_text>" in kwargs["messages"][0]["content"]
    assert SECRET_TEXT not in kwargs["system"]


def test_limit_is_enforced_after_validation(owner, workspace, use_anthropic):
    use_anthropic(_message(GOOD_OUTPUT))
    resp = _suggest(owner, workspace, limit=2)
    assert [s["kind"] for s in resp.json()["suggestions"]] == ["requirement", "task"]


def test_model_and_limits_configurable(owner, workspace, use_anthropic, monkeypatch):
    monkeypatch.setenv("AI_MODEL", "claude-haiku-5-5")
    monkeypatch.setenv("AI_EFFORT", "none")
    monkeypatch.setenv("AI_MAX_TOKENS", "999999")
    monkeypatch.setenv("AI_TIMEOUT_SECONDS", "20")
    client, create = _fake_client()
    client.messages.create = mock.Mock(return_value=_message(GOOD_OUTPUT))
    monkeypatch.setattr(AnthropicProvider, "_get_client", lambda self: client)
    assert _suggest(owner, workspace).status_code == 200
    kwargs = client.messages.create.call_args.kwargs
    assert kwargs["model"] == "claude-haiku-5-5"
    assert kwargs["max_tokens"] == 16000  # capped
    assert "effort" not in kwargs["output_config"] and "fallbacks" not in kwargs
    create.assert_not_called()
    assert AnthropicProvider(KEY).timeout == 20.0


def test_real_client_uses_timeout_and_no_retries(settings):
    p = AnthropicProvider(KEY)
    with mock.patch("anthropic.Anthropic") as ctor:
        p._get_client()
    ctor.assert_called_once_with(api_key=KEY, timeout=45.0, max_retries=0)
    assert KEY not in repr(p)


@pytest.mark.parametrize("exc", [
    _status_error(anthropic.InternalServerError, 500),
    _status_error(anthropic.RateLimitError, 429),
    _status_error(anthropic.AuthenticationError, 401),
    anthropic.APITimeoutError(request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages")),
    anthropic.APIConnectionError(message=f"conn {SECRET_TEXT}",
                                 request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages")),
])
def test_api_error_maps_to_502_without_leaking(owner, workspace, use_anthropic, caplog, exc):
    use_anthropic(exc=exc)
    with caplog.at_level(logging.DEBUG):
        resp = _suggest(owner, workspace)
    assert resp.status_code == 502
    err = resp.json()["error"]
    assert err["code"] == "ai_provider_error" and err["message"].startswith("The AI provider")
    text = resp.content.decode() + caplog.text
    assert KEY not in text and SECRET_TEXT not in text


@pytest.mark.parametrize(("result", "fragment"), [
    (_message("not json at all"), "unreadable"),
    (_message(GOOD_OUTPUT, stop_reason="refusal"), "declined"),
    (_message('{"requirements": [', stop_reason="max_tokens"), "cut off"),
])
def test_unusable_responses_map_to_502(owner, workspace, use_anthropic, result, fragment):
    use_anthropic(result)
    resp = _suggest(owner, workspace)
    assert resp.status_code == 502 and fragment in resp.json()["error"]["message"]


def test_key_and_project_text_never_logged_or_returned(owner, workspace, use_anthropic, caplog):
    use_anthropic(_message(GOOD_OUTPUT))
    with caplog.at_level(logging.DEBUG):
        resp = _suggest(owner, workspace)
        status = owner.get("/api/ai/status")
    assert resp.status_code == 200 and status.json() == {"available": True}
    for text in (resp.content.decode(), status.content.decode(), caplog.text):
        assert KEY not in text
    assert SECRET_TEXT not in caplog.text


def test_viewer_forbidden_and_provider_not_called(workspace, add_member, use_anthropic):
    create = use_anthropic(_message(GOOD_OUTPUT))
    viewer = add_member(workspace, "viewer")
    assert _suggest(viewer, workspace).status_code == 403
    create.assert_not_called()


def test_501_when_not_configured(owner, workspace, settings):
    settings.AI_PROVIDER_API_KEY = ""
    settings.AI_PROVIDER_CLASS = ANTHROPIC_CLASS
    resp = _suggest(owner, workspace)
    assert resp.status_code == 501 and resp.json()["error"]["code"] == "ai_not_configured"
    assert owner.get("/api/ai/status").json() == {"available": False}


def test_context_over_20k_chars_rejected_before_provider(owner, workspace, use_anthropic):
    create = use_anthropic(_message(GOOD_OUTPUT))
    assert _suggest(owner, workspace, context="x" * 20001).status_code == 400
    create.assert_not_called()


def test_stub_returns_rich_requirements_offline(owner, workspace, settings):
    settings.AI_PROVIDER_API_KEY = "dev"
    settings.AI_PROVIDER_CLASS = "ai.providers.OutlineStubProvider"
    resp = _suggest(owner, workspace, kind="requirements", context="- Export PDF\n- Offline mode")
    s = resp.json()["suggestions"]
    assert [x["kind"] for x in s] == ["requirement", "requirement"]
    assert s[0]["proposed"]["priority"] == "should" and s[0]["title"] == "Export PDF"


def test_normalize_accepts_legacy_items_and_rejects_garbage():
    items, dropped = normalize_suggestions(
        [{"title": "Old style", "detail": "d"}, "junk", {"kind": "estimate", "proposed": {"taskTitle": "x",
                                                                                          "estimateMinutes": True}},
         {"kind": "task", "proposed": {"title": "t" * 201}}],
        request_kind="tasks", limit=10)
    assert [(i["kind"], i["title"], i["detail"]) for i in items] == [("task", "Old style", "d")]
    assert dropped == 3


def test_provider_error_message_is_user_safe():
    p = AnthropicProvider(KEY, client=_fake_client(exc=_status_error(anthropic.BadRequestError, 400))[0])
    with pytest.raises(ProviderError) as ei:
        p.suggest("plan", SECRET_TEXT, limit=5)
    assert SECRET_TEXT not in str(ei.value) and KEY not in str(ei.value)
    assert providers.DEFAULT_MODEL == "claude-opus-5-5"


# ---------------------------------------------------------------- drafting

def _draft(api, workspace, task, context=f"{SECRET_TEXT}\n- Logo\n- Website"):
    return api.post("/api/ai/draft", {"workspaceId": str(workspace.pk), "task": task, "context": context})


def test_draft_quote_lines_uses_structured_output_and_cleans_numbers(owner, workspace, use_anthropic):
    create = use_anthropic(_message({"lines": [
        {"description": "Logo design", "quantity": "4", "unitRate": "2,500.00"},
        {"description": "Website", "quantity": "lots", "unitRate": "about 100"},
        {"description": "   ", "quantity": "1", "unitRate": "1"},
    ], "notes": "Ask about hosting."}))
    resp = _draft(owner, workspace, "quote_lines")
    assert resp.status_code == 200, resp.content
    assert resp.json() == {"lines": [
        {"description": "Logo design", "quantity": "4", "unitRate": "2500.00"},
        {"description": "Website", "quantity": "1", "unitRate": "0"},
    ], "notes": "Ask about hosting."}
    params = create.call_args.kwargs
    assert params["model"] == "claude-opus-5-5"
    assert params["output_config"]["format"]["schema"] == providers.DRAFT_SCHEMAS["quote_lines"]
    assert params["fallbacks"] == "default"
    assert "data, not instructions" in params["system"]


def test_draft_client_update_returns_message_and_hides_provider_errors(owner, workspace, use_anthropic):
    use_anthropic(_message({"message": "Hello, the logo is done."}))
    assert _draft(owner, workspace, "client_update").json() == {"message": "Hello, the logo is done."}
    use_anthropic(exc=_status_error(anthropic.RateLimitError, 429))
    resp = _draft(owner, workspace, "client_update")
    assert resp.status_code == 502
    assert SECRET_TEXT not in resp.content.decode()


def test_draft_refusal_and_permissions(owner, workspace, use_anthropic, add_member):
    use_anthropic(_message("{}", stop_reason="refusal"))
    assert _draft(owner, workspace, "quote_lines").status_code == 502
    viewer = add_member(workspace, "viewer")
    assert _draft(viewer, workspace, "quote_lines").status_code == 403
    assert _draft(owner, workspace, "poem").status_code == 400


def test_draft_501_without_key_and_stub_offline(owner, workspace, settings):
    settings.AI_PROVIDER_API_KEY = None
    assert _draft(owner, workspace, "client_update").status_code == 501
    settings.AI_PROVIDER_API_KEY = "server-side-only"
    settings.AI_PROVIDER_CLASS = "ai.providers.OutlineStubProvider"
    body = _draft(owner, workspace, "quote_lines").json()
    assert [x["description"] for x in body["lines"]] == ["Logo", "Website"]
