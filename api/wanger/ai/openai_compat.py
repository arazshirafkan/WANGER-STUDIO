import time
from typing import Any

import httpx

from .base import Completion, ProviderError


class OpenAICompatibleProvider:
    """Any service with an OpenAI-style /chat/completions endpoint and JSON-schema output, including self-hosted ones."""

    id = "openai-compatible"

    def __init__(
        self, base_url: str, api_key: str, models: list[str], timeout: float, retries: int, transport: httpx.BaseTransport | None = None
    ):
        self.models, self.retries, self.backoff = models, retries, 1.0
        self.c = httpx.Client(
            base_url=base_url.rstrip("/") + "/",
            timeout=timeout,
            transport=transport,
            headers={"Authorization": f"Bearer {api_key}"} if api_key else {},
        )

    def complete(self, model: str, system: str, user: str, schema: dict[str, Any]) -> Completion:
        body = {
            "model": model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_schema", "json_schema": {"name": "mix_advice", "strict": True, "schema": schema}},
        }
        for i in range(self.retries + 1):
            last = i == self.retries
            try:
                r = self.c.post("chat/completions", json=body)
            except httpx.TimeoutException as e:
                raise ProviderError("timeout", "The AI provider took too long to answer") from e
            except httpx.HTTPError as e:
                if last:
                    raise ProviderError("unavailable", "The AI provider is unavailable") from e
            else:
                if r.status_code < 400:
                    return self._parse(r, model)
                if r.status_code in (401, 403):
                    raise ProviderError("config", "The server's AI provider key was rejected")
                if r.status_code != 429 and r.status_code < 500:
                    raise ProviderError("config", "The AI provider rejected the request")
                if last:
                    raise ProviderError(
                        "rate_limited" if r.status_code == 429 else "unavailable", "The AI provider is busy. Try again in a minute."
                    )
            time.sleep(self.backoff * 2**i)
        raise ProviderError("unavailable", "The AI provider is unavailable")

    @staticmethod
    def _parse(r: httpx.Response, model: str) -> Completion:
        try:
            d = r.json()
            ch, u = d["choices"][0], d.get("usage") or {}
            tin, tout, text = int(u.get("prompt_tokens", 0)), int(u.get("completion_tokens", 0)), ch["message"].get("content")
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as e:
            raise ProviderError("bad_output", "The AI provider returned an unreadable answer") from e
        if ch["message"].get("refusal"):
            raise ProviderError("refused", "The model declined to answer this question", tin, tout)
        if ch.get("finish_reason") != "stop" or not isinstance(text, str):
            raise ProviderError("bad_output", "The model did not return a complete answer", tin, tout)
        return Completion(text, str(d.get("model", model)), tin, tout)
