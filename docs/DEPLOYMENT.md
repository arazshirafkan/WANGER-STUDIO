# Deployment

Nothing has been deployed. No staging or production environment, domain or paid service was created.

## Container

`Dockerfile` builds the web app and the API into one image that runs as an unprivileged user, applies migrations on start and has a health check. CI builds it on every push. `docker compose up --build` adds PostgreSQL for local use; the compose file itself has not been run, because the build environment had no Docker daemon.

With several replicas, run `alembic upgrade head` once as a release step instead of on every start.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | local | `postgresql+psycopg://…` |
| `COOKIE_SECURE` | `true` | Keep true behind https |
| `REGISTRATION_OPEN` | `true` | Close to stop new accounts |
| `STORAGE` | `local` | `s3` for any S3-compatible service |
| `STORAGE_DIR` | `/data/media` in the image | Needs a persistent volume |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | | |
| `S3_PRESIGN` | `false` | Direct signed downloads; the bucket needs CORS for your origin |
| `MAX_UPLOAD_MB`, `USER_QUOTA_MB`, `MAX_DOCUMENT_MB` | 500, 5000, 8 | |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODELS` | | Optional, billed |
| `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODELS` | | Optional |
| `AI_MONTHLY_LIMIT` | 50 | Requests per user per month |
| `FORWARDED_ALLOW_IPS` | 127.0.0.1 | Address of your reverse proxy |

## Before going public

1. HTTPS. Browsers give no microphone access without it.
2. Managed PostgreSQL with backups and a tested restore.
3. Private bucket, or a backed-up volume.
4. Email verification and password reset (not built yet).
5. Your proxy's body limit at or above `MAX_UPLOAD_MB`.
6. Privacy policy and terms.
7. Tests with real microphones on the browsers you support.

Live S3 or R2 is BLOCKED (no credentials); the adapter is tested against a simulated S3.
