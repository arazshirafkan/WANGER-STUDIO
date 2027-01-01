import json

import httpx
import httpx2
import pytest
from sqlalchemy import text

from wanger.ai import advice
from wanger.ai.anthropic_provider import AnthropicProvider
from wanger.ai.base import Completion, ProviderError
from wanger.ai.openai_compat import OpenAICompatibleProvider
from wanger.config import settings
from wanger.db import engine

CTX = {
    "tempo": 96,
    "time_signature": "4/4",
    "key": "A minor",
    "genre": "Demo",
    "master_effects": [],
    "measurements": None,
    "tracks": [{"id": "t1", "type": "vocal", "volume_db": -4, "pan": 0, "muted": False, "clips": 2, "effects": []}],
}
GOOD = {
    "answer": "Tame the peaks.",
    "suggestions": [
        {
            "title": "Compress",
            "reason": "Crest is 18 dB",
            "track_id": "t1",
            "effect": "compressor",
            "confidence": "medium",
            "parameters": [{"id": "threshold", "value": -9999}, {"id": "bogus", "value": 1}],
        },
        {"title": "Ghost", "reason": "r", "track_id": "nope", "effect": "compressor", "confidence": "low", "parameters": []},
        {"title": "Unknown", "reason": "r", "track_id": None, "effect": "autotune-9000", "confidence": "low", "parameters": []},
    ],
}


class Fake:
    id, models = "fake", ["fake-1"]

    def __init__(self, out):
        self.out, self.seen = out, []

    def complete(self, model, system, user, schema):
        self.seen.append(user)
        if isinstance(self.out, Exception):
            raise self.out
        return Completion(self.out, "fake-1", 100, 20)


@pytest.fixture
def use(monkeypatch):
    def f(out):
        p = Fake(out if isinstance(out, Exception | str) else json.dumps(out))
        monkeypatch.setattr("wanger.routes.assist.providers", lambda: {"fake": p})
        return p

    return f


def body(**k):
    return {"provider": "fake", "model": "fake-1", "question": "Why?", "language": "fa", "context": CTX, **k}


def test_disabled_without_keys(make_user):
    a = make_user()
    s = a.get("/api/v1/ai/status").json()
    assert s["enabled"] is False and s["providers"] == []
    assert a.post("/api/v1/ai/assist", json=body()).status_code == 503


def test_advice_is_validated_and_clamped(make_user, use):
    a, p = make_user(), use(GOOD)
    r = a.post("/api/v1/ai/assist", json=body()).json()
    assert r["ai_generated"] is True and r["usage"] == {"input_tokens": 100, "output_tokens": 20}
    assert len(r["suggestions"]) == 1
    lo = advice.CATALOG["compressor"]["params"]["threshold"][0]
    assert r["suggestions"][0]["parameters"] == [{"id": "threshold", "value": lo}]
    assert json.loads(p.seen[0])["language"] == "Persian"
    u = a.get("/api/v1/usage").json()
    assert u["ai_used"] == 1 and u["ai_runs"][0]["status"] == "ok"
    with engine().connect() as c:  # neither question nor answer is kept
        assert "Why?" not in str(c.execute(text("select * from ai_runs")).all()) and "Tame" not in str(
            c.execute(text("select * from ai_runs")).all()
        )


def test_context_rejects_extra_data(make_user, use):
    a, p = make_user(), use(GOOD)
    assert a.post("/api/v1/ai/assist", json=body(context={**CTX, "audio": "UklGR"})).status_code == 422
    t = {**CTX["tracks"][0], "name": "Private"}
    assert a.post("/api/v1/ai/assist", json=body(context={**CTX, "tracks": [t]})).status_code == 422
    assert p.seen == []


@pytest.mark.parametrize(
    ("out", "code", "status"),
    [
        ("not json", 502, "bad_output"),
        ({"answer": 1}, 502, "bad_output"),
        (ProviderError("timeout", "slow"), 504, "timeout"),
        (ProviderError("refused", "no", 5, 1), 422, "refused"),
    ],
)
def test_failures_are_reported_and_recorded(make_user, use, out, code, status):
    a = make_user()
    use(out)
    assert a.post("/api/v1/ai/assist", json=body()).status_code == code
    assert a.get("/api/v1/usage").json()["ai_runs"][0]["status"] == status


def test_monthly_limit_and_model_allowlist(make_user, use, monkeypatch):
    a, p = make_user(), use(GOOD)
    monkeypatch.setattr(settings(), "ai_monthly_limit", 1)
    assert a.post("/api/v1/ai/assist", json=body(model="expensive")).status_code == 422
    assert [a.post("/api/v1/ai/assist", json=body()).status_code for _ in range(2)] == [200, 429]
    assert len(p.seen) == 1


# ---- adapters against a mocked transport: request shape and response handling, no network ----
def msg(stop="end_turn", content=None):
    return {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "model": "claude-x",
        "content": content
        if content is not None
        else [{"type": "thinking", "thinking": "", "signature": "s"}, {"type": "text", "text": "{}"}],
        "stop_reason": stop,
        "stop_sequence": None,
        "usage": {"input_tokens": 7, "output_tokens": 3},
    }


def anthropic_with(handler, retries=0):
    return AnthropicProvider("k", ["m"], 5, retries, http_client=httpx2.Client(transport=httpx2.MockTransport(handler)))


def test_anthropic_request_and_reply():
    seen = []

    def h(req):
        seen.append((req.url.path, json.loads(req.content), req.headers))
        return httpx2.Response(200, json=msg())

    c = anthropic_with(h).complete("m", "sys", "user", advice.SCHEMA)
    assert (c.text, c.input_tokens, c.output_tokens) == ("{}", 7, 3)
    path, b, head = seen[0]
    assert path == "/v1/messages" and b["output_config"]["format"]["type"] == "json_schema" and b["fallbacks"] == "default"
    assert "server-side-fallback" in head["anthropic-beta"]
    assert not {"temperature", "top_p", "top_k", "thinking", "tool_choice"} & set(b)


@pytest.mark.parametrize(
    ("resp", "kind"),
    [
        ((200, msg("refusal", [])), "refused"),
        ((200, msg("max_tokens")), "bad_output"),
        ((200, msg("schema_enforcement_failed")), "bad_output"),
        ((401, {"type": "error", "error": {"type": "authentication_error", "message": "x"}}), "config"),
        ((429, {"type": "error", "error": {"type": "rate_limit_error", "message": "x"}}), "rate_limited"),
        ((400, {"type": "error", "error": {"type": "invalid_request_error", "message": "x"}}), "config"),
        ((529, {"type": "error", "error": {"type": "overloaded_error", "message": "x"}}), "unavailable"),
    ],
)
def test_anthropic_errors(resp, kind):
    with pytest.raises(ProviderError) as e:
        anthropic_with(lambda _: httpx2.Response(resp[0], json=resp[1])).complete("m", "s", "u", advice.SCHEMA)
    assert e.value.kind == kind


def test_anthropic_timeout():
    def h(req):
        raise httpx2.ReadTimeout("t", request=req)

    with pytest.raises(ProviderError) as e:
        anthropic_with(h).complete("m", "s", "u", advice.SCHEMA)
    assert e.value.kind == "timeout"


def compat(handler, retries=2):
    p = OpenAICompatibleProvider("http://llm.local/v1", "k", ["m"], 5, retries, transport=httpx.MockTransport(handler))
    p.backoff = 0
    return p


def test_compat_retries_then_succeeds():
    n = []

    def h(req):
        n.append(str(req.url))
        return (
            httpx.Response(503)
            if len(n) < 3
            else httpx.Response(
                200,
                json={
                    "model": "m",
                    "choices": [{"finish_reason": "stop", "message": {"content": "{}"}}],
                    "usage": {"prompt_tokens": 4, "completion_tokens": 2},
                },
            )
        )

    c = compat(h).complete("m", "s", "u", advice.SCHEMA)
    assert (c.input_tokens, c.output_tokens, len(n), n[0]) == (4, 2, 3, "http://llm.local/v1/chat/completions")


@pytest.mark.parametrize(
    ("code", "js", "kind", "calls"),
    [
        (429, {}, "rate_limited", 3),
        (500, {}, "unavailable", 3),
        (401, {}, "config", 1),
        (400, {}, "config", 1),
        (200, {}, "bad_output", 1),
        (200, {"choices": [{"finish_reason": "length", "message": {"content": "{"}}]}, "bad_output", 1),
        (200, {"choices": [{"finish_reason": "stop", "message": {"content": None, "refusal": "no"}}]}, "refused", 1),
    ],
)
def test_compat_errors(code, js, kind, calls):
    n = []

    def h(_):
        n.append(1)
        return httpx.Response(code, json=js)

    with pytest.raises(ProviderError) as e:
        compat(h).complete("m", "s", "u", advice.SCHEMA)
    assert e.value.kind == kind and len(n) == calls


def test_accepts_exactly_what_the_web_app_sends(make_user, use):
    """context.json is generated by the web app's own test suite."""
    from pathlib import Path

    use(GOOD)
    ctx = json.loads((Path(__file__).parent / "context.json").read_text())
    assert make_user().post("/api/v1/ai/assist", json=body(context=ctx)).status_code == 200
