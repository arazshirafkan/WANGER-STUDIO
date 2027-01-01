#!/usr/bin/env bash
# The real API serving the production build, on a throw-away database and media folder.
set -euo pipefail
cd "$(dirname "$0")/../../api"
export DATABASE_URL="${E2E_DATABASE_URL:-postgresql+psycopg://wanger:wanger@127.0.0.1:5432/wanger_e2e}"
export COOKIE_SECURE=false WEB_DIR=../web/dist STORAGE=local STORAGE_DIR="$(mktemp -d)"
export ANTHROPIC_API_KEY= OPENAI_API_KEY= OPENAI_BASE_URL= OPENAI_MODELS=   # never reach a paid provider
PY="${PYTHON:-$([ -x /opt/venv/bin/python ] && echo /opt/venv/bin/python || echo python3)}"
"$PY" - <<'PY'
from sqlalchemy import text
from wanger.db import engine
assert "e2e" in engine().url.database, "refusing to reset a database that is not an e2e database"
with engine().begin() as c:
    c.execute(text("DROP SCHEMA public CASCADE"))
    c.execute(text("CREATE SCHEMA public"))
PY
"$PY" -m alembic upgrade head
exec "$PY" -m uvicorn wanger.app:app --port "$1" --log-level warning
