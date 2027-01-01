# Costs

Editing, effects, analysis and export run on the user's computer, so they cost the operator nothing. The project can be run entirely on free software on your own machine.

| Item | Cost driver | Control |
|---|---|---|
| Server | One small container; it stores and checks, it does not process audio | |
| PostgreSQL | Full document per saved version | `MAX_DOCUMENT_MB`; add a retention policy |
| Storage | Mono WAV at 48 kHz, 32-bit float: about 11.5 MB per minute, stereo 23 MB | `USER_QUOTA_MB`, `MAX_UPLOAD_MB` |
| Traffic | Each collaborator downloads each file once per browser | |
| AI | Tokens per request | `AI_MONTHLY_LIMIT`, model list, off without a key |

**AI estimate.** The default Anthropic model was listed at $4 per million input tokens and $20 per million output tokens on 10 December 2026; check the current price. Assuming 3,000 input and 1,500 output tokens, one request costs about $0.04, and 50 requests per user per month about $2.10. Token counts are an assumption: no live request has been made. Real counts are recorded in `ai_runs`.

No paid service was created or used while building this.
