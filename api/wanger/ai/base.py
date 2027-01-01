"""Provider-independent interface. A provider turns one prompt plus a JSON schema into JSON text; everything else is shared."""

from dataclasses import dataclass
from typing import Any, Protocol


@dataclass(frozen=True)
class Completion:
    text: str
    model: str
    input_tokens: int
    output_tokens: int


class ProviderError(Exception):
    """kind: timeout | rate_limited | refused | bad_output | config | unavailable. The message is safe to show to users."""

    def __init__(self, kind: str, message: str, input_tokens: int = 0, output_tokens: int = 0):
        super().__init__(message)
        self.kind, self.input_tokens, self.output_tokens = kind, input_tokens, output_tokens


class Provider(Protocol):
    id: str
    models: list[str]

    def complete(self, model: str, system: str, user: str, schema: dict[str, Any]) -> Completion: ...
