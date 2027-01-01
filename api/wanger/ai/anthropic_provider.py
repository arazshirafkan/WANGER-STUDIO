from typing import Any

import anthropic

from .base import Completion, ProviderError


class AnthropicProvider:
    id = "anthropic"

    def __init__(self, api_key: str, models: list[str], timeout: float, retries: int, http_client: Any = None):
        self.models = models
        self.c = anthropic.Anthropic(api_key=api_key, timeout=timeout, max_retries=retries, http_client=http_client)

    def complete(self, model: str, system: str, user: str, schema: dict[str, Any]) -> Completion:
        try:
            m = self.c.beta.messages.create(
                model=model,
                max_tokens=16000,
                system=system,
                messages=[{"role": "user", "content": user}],
                output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
                # If a safety classifier declines a harmless question, the API retries it on a fallback model within this call.
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except anthropic.APITimeoutError as e:
            raise ProviderError("timeout", "The AI provider took too long to answer") from e
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as e:
            raise ProviderError("config", "The server's AI provider key was rejected") from e
        except anthropic.RateLimitError as e:
            raise ProviderError("rate_limited", "The AI provider is busy. Try again in a minute.") from e
        except anthropic.BadRequestError as e:
            raise ProviderError("config", "The AI provider rejected the request") from e
        except (anthropic.APIStatusError, anthropic.APIConnectionError) as e:
            raise ProviderError("unavailable", "The AI provider is unavailable") from e
        u = m.usage
        tin = u.input_tokens + (u.cache_read_input_tokens or 0) + (u.cache_creation_input_tokens or 0)
        if m.stop_reason == "refusal":
            raise ProviderError("refused", "The model declined to answer this question", tin, u.output_tokens)
        texts = [b.text for b in m.content if b.type == "text"]
        if m.stop_reason != "end_turn" or not texts:
            raise ProviderError("bad_output", "The model did not return a complete answer", tin, u.output_tokens)
        return Completion(texts[-1], m.model, tin, u.output_tokens)
