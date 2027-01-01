import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

# Tests must never reach a paid provider or a developer's real data, whatever the shell exports.
for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODELS"):
    os.environ[k] = ""
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL", "postgresql+psycopg://wanger:wanger@127.0.0.1:5432/wanger_test")
os.environ["COOKIE_SECURE"] = "false"

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from wanger.app import app  # noqa: E402
from wanger.config import settings  # noqa: E402
from wanger.db import Base, engine  # noqa: E402
from wanger.storage import storage  # noqa: E402

ROOT = Path(__file__).parent.parent
H = {"X-Wanger-Client": "test"}


@pytest.fixture(scope="session", autouse=True)
def schema():
    assert "test" in str(engine().url.database), "refusing to reset a database that is not a test database"
    with engine().begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE"))
        c.execute(text("CREATE SCHEMA public"))
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=ROOT, check=True)


@pytest.fixture(autouse=True)
def clean(schema, tmp_path, monkeypatch):
    with engine().begin() as c:
        c.execute(text("TRUNCATE " + ",".join(t.name for t in Base.metadata.sorted_tables) + " CASCADE"))
    monkeypatch.setattr(settings(), "storage_dir", str(tmp_path))
    storage.cache_clear()
    yield
    storage.cache_clear()


def client() -> TestClient:
    return TestClient(app, headers=H)


@pytest.fixture
def anon():
    return client()


@pytest.fixture
def make_user():
    def f(name="ada"):
        c = client()
        r = c.post("/api/v1/auth/register", json={"email": f"{name}@example.com", "password": "correct horse 1", "display_name": name})
        assert r.status_code == 201, r.text
        c.me = r.json()
        return c

    return f


def track(i="t1", **k):
    return {"id": i, "name": i, "type": "audio", "volume": 0, "clips": [], "takes": [], "fx": [], **k}


def doc(**k):
    return {"id": str(uuid.uuid4()), "name": "Song", "tempo": 120, "status": "DRAFT", "tracks": [track()], "media": {}, **k}


def wav(n=400, fill=b"\x01\x02"):
    d = fill * n
    return (
        b"RIFF"
        + (36 + len(d)).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
        + b"\x01\x00\x01\x00\x80\xbb\x00\x00\x00\x77\x01\x00\x02\x00\x10\x00data"
        + len(d).to_bytes(4, "little")
        + d
    )


@pytest.fixture
def shared(make_user):
    """An owner's project plus a function that adds a member with a role."""
    owner = make_user("owner")
    pid = owner.post("/api/v1/projects", json={"document": doc()}).json()["id"]

    def join(role, name=None):
        c = make_user(name or role.lower())
        r = owner.post(f"/api/v1/projects/{pid}/invitations", json={"email": c.me["email"], "role": role})
        assert r.status_code == 201, r.text
        assert c.post("/api/v1/invitations/accept", json={"token": r.json()["token"]}).status_code == 200
        return c

    return owner, pid, join
