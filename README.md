# Wanger Studio

A digital audio workstation that runs in the browser: record, edit, mix, master and export, in English or Persian (full right-to-left). Editing works without an account, a server or an AI provider. An optional server adds accounts, cloud copies, collaboration and AI mix suggestions.

Status: **working first version, not production-hardened.** What is tested and what is missing is listed in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) and [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md).

## Run it

Everything in one container plus PostgreSQL:

```sh
docker compose up --build      # http://localhost:8000
```

For development (Node 22, Python 3.13, PostgreSQL 16):

```sh
cd api
python -m venv .venv && . .venv/bin/activate && pip install -e '.[dev]'
cp .env.example .env           # set DATABASE_URL, and COOKIE_SECURE=false for plain http
alembic upgrade head && uvicorn wanger.app:app --reload

cd web && npm ci && npm run dev    # http://localhost:5173, proxies /api to port 8000
```

AI suggestions are off until the server has a credential. They are billed by the provider.

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

A deployed server takes `ANTHROPIC_API_KEY`, or `OPENAI_BASE_URL`, `OPENAI_API_KEY` and `OPENAI_MODELS` for an OpenAI-compatible service. Keys stay on the server.

## Check it

```sh
cd web && npm run build && npm test && npm run e2e -- --trace off
cd api && ruff check . && ruff format --check . && pytest
```

See [docs/TESTING.md](docs/TESTING.md) for what each suite covers.

## Layout

| Path | Contents |
|---|---|
| `web/src/dsp` | Signal processing: effects, pitch, restoration, loudness, analysis, WAV |
| `web/src/engine` | Mixer and transport, instruments, offline export, worklet and worker |
| `web/src/model`, `storage`, `state` | Project document, IndexedDB, actions and undo |
| `web/src/ui`, `pages` | Interface |
| `api/wanger` | FastAPI server; `api/migrations` holds the schema |
| `docs` | Architecture, workflow, limits, deployment |

Documentation index: [requirements](docs/PRODUCT_REQUIREMENTS.md) · [architecture](docs/ARCHITECTURE.md) · [audio engine](docs/AUDIO_ENGINE.md) · [DSP](docs/DSP_ARCHITECTURE.md) · [DAW workflow](docs/DAW_WORKFLOW.md) · [vocal](docs/VOCAL_STUDIO.md) · [guitar](docs/GUITAR_STUDIO.md) · [mixing and mastering](docs/MIXING_MASTERING.md) · [AI assistant](docs/AI_MUSIC_ASSISTANT.md) · [project format](docs/PROJECT_FORMAT.md) · [API](docs/API.md) · [database](docs/DATABASE.md) · [security](docs/SECURITY.md) · [licensing](docs/COPYRIGHT_AND_LICENSING.md) · [deployment](docs/DEPLOYMENT.md) · [testing](docs/TESTING.md) · [costs](docs/COST_MODEL.md) · [audit](docs/PROJECT_AUDIT.md)
