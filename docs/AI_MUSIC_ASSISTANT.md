# AI assistant

Optional. Nothing in recording, editing, mixing or exporting needs it, and without a key the built-in measured advice still works.

## Flow

1. The user turns on sharing and writes a question.
2. The browser sends **tempo, time signature, key, genre, track types and settings, effect names, and measurements**. No audio, no project, track or artist names. The server rejects unknown fields. VERIFIED by tests on both sides.
3. The server checks the monthly limit and calls the chosen provider.
4. The reply must match a schema. Effects and parameters that do not exist are dropped, values are clamped to their range. VERIFIED.
5. Each suggestion shows its reason, confidence and parameters. The user can change them, listen to a preview, then apply or ignore. Applying is an ordinary edit and can be undone.

## Providers

| Provider | Status |
|---|---|
| Anthropic, official SDK | Request, reply, refusal, timeout and error handling tested against a simulated HTTP service. **Live call BLOCKED: no key** |
| Any OpenAI-compatible service | Same |

Timeout 90 s and 2 retries by default. Each run is recorded with provider, model, token counts and outcome, not its text. Tests never call a paid service.

For Anthropic, the default model `claude-opus-5-6` requires 30-day data retention; under a zero-data-retention agreement set `ANTHROPIC_MODELS=claude-opus-5-5`. Server-side fallback is enabled: if a safety filter declines a request, Anthropic may answer with another model, and that model's name is recorded.

## Not implemented

Generation of music, stems or voices. The provider interface (`api/wanger/ai/base.py`) is where such an adapter would go. Requirements before adding one: explicit consent, output marked as AI-generated in the project (`MediaRef.source`), no voice cloning without recorded authorisation, no imitation of a named artist, and a cost shown before each run.
