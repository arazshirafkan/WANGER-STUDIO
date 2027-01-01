import threading

import pytest
from conftest import client, doc, track, wav
from sqlalchemy import text

from wanger.config import settings
from wanger.db import engine
from wanger.models import AuditLog  # noqa: F401
from wanger.storage import LocalStorage, sniff_audio

P = "/api/v1/projects"


def up(c, pid, data=None, cid="m1", **k):
    return c.post(
        f"{P}/{pid}/media",
        data={"client_id": cid, "name": "take 1.wav", "source": "recording", **k},
        files={"file": ("x.exe", data if data is not None else wav(), "text/html")},
    )


# ---- accounts ----
def test_register_login_logout(anon, make_user):
    a = make_user("ada")
    assert a.get("/api/v1/auth/me").json()["email"] == "ada@example.com"
    r = anon.post("/api/v1/auth/login", json={"email": "ADA@example.com", "password": "correct horse 1"})
    assert r.status_code == 200
    c = r.headers["set-cookie"].lower()
    assert "httponly" in c and "samesite=lax" in c
    tok = anon.cookies["wanger_session"]
    assert anon.post("/api/v1/auth/logout").status_code == 204
    # the token itself is dead, not only the cookie
    assert client().get("/api/v1/auth/me", headers={"Cookie": f"wanger_session={tok}"}).status_code == 401


def test_secrets_are_hashed_at_rest(make_user):
    a = make_user()
    with engine().connect() as c:
        pw = c.scalar(text("select password_hash from users"))
        th = c.scalar(text("select token_hash from sessions"))
    assert pw.startswith("$argon2id$") and th != a.cookies["wanger_session"]


def test_bad_credentials_duplicate_and_weak(anon, make_user):
    make_user("ada")
    bad = anon.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": "nope"})
    unknown = anon.post("/api/v1/auth/login", json={"email": "bob@example.com", "password": "nope"})
    assert bad.status_code == unknown.status_code == 401 and bad.json() == unknown.json()
    j = {"email": "ada@example.com", "password": "correct horse 1", "display_name": "x"}
    assert anon.post("/api/v1/auth/register", json=j).status_code == 409
    assert anon.post("/api/v1/auth/register", json={**j, "email": "c@example.com", "password": "short"}).status_code == 422


def test_login_is_rate_limited(anon, make_user):
    make_user("ada")
    codes = [anon.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": "x"}).status_code for _ in range(12)]
    assert codes[:10] == [401] * 10 and codes[10:] == [429] * 2


def test_mutations_need_client_header(make_user):
    a = make_user()
    del a.headers["X-Wanger-Client"]
    assert a.post(P, json={"document": doc()}).status_code == 403
    assert a.get(P).status_code == 200


def test_account_delete_removes_audio(make_user, tmp_path):
    a = make_user()
    pid = a.post(P, json={"document": doc()}).json()["id"]
    assert up(a, pid).status_code == 201
    assert [f for f in tmp_path.rglob("*") if f.is_file()]
    assert a.request("DELETE", "/api/v1/auth/me", json={"password": "wrong"}).status_code == 403
    assert a.request("DELETE", "/api/v1/auth/me", json={"password": "correct horse 1"}).status_code == 204
    assert a.get("/api/v1/auth/me").status_code == 401
    assert not [f for f in tmp_path.rglob("*") if f.is_file()]


# ---- projects ----
def test_every_route_requires_sign_in(anon):
    for r in anon.get("/api/openapi.json").json()["paths"].items():
        path, ops = r
        if not path.startswith("/api/v1") or path in ("/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/logout"):
            continue
        for method in ops:
            code = anon.request(method, path.replace("{rev}", "1").replace("{", "").replace("}", "")).status_code
            assert code == 401, (method, path, code)


def test_versions_are_append_only_and_conflicts_are_refused(make_user):
    a = make_user()
    pid = a.post(P, json={"document": doc(), "label": "first"}).json()["id"]
    assert a.put(f"{P}/{pid}", json={"document": doc(name="Two", tempo=90, status="IN_REVIEW"), "base_revision": 1}).json()["revision"] == 2
    r = a.put(f"{P}/{pid}", json={"document": doc(name="Lost"), "base_revision": 1})
    assert r.status_code == 409 and r.json()["detail"]["revision"] == 2
    assert a.get(f"{P}/{pid}").json()["document"]["name"] == "Two"
    li = a.get(P).json()[0]
    assert (li["name"], li["tempo"], li["status"], li["role"], li["owner"]) == ("Two", 90, "IN_REVIEW", "OWNER", "ada")
    assert a.post(f"{P}/{pid}/versions/1/restore").json()["revision"] == 3
    assert a.get(f"{P}/{pid}").json()["document"]["name"] == "Song"
    assert [v["revision"] for v in a.get(f"{P}/{pid}/versions").json()] == [3, 2, 1]
    assert a.get(f"{P}/{pid}/versions/2").json()["document"]["name"] == "Two"


def test_parallel_saves_one_wins(make_user):
    a = make_user()
    pid = a.post(P, json={"document": doc()}).json()["id"]
    codes = []
    ts = [
        threading.Thread(
            target=lambda i=i: codes.append(a.put(f"{P}/{pid}", json={"document": doc(name=f"n{i}"), "base_revision": 1}).status_code)
        )
        for i in range(6)
    ]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(codes) == [200] + [409] * 5


@pytest.mark.parametrize(
    "bad", [{"name": ""}, {"name": "x" * 201}, {"tracks": "no"}, {"tracks": [{"x": 1}]}, {"name": "a\x00b"}, {"key": "a\x00b"}]
)
def test_invalid_documents(make_user, bad):
    assert make_user().post(P, json={"document": doc(**bad)}).status_code == 422


def test_document_size_limit(make_user, monkeypatch):
    a = make_user()
    monkeypatch.setattr(settings(), "max_document_mb", 0.01)
    assert a.post(P, json={"document": doc(notes="x" * 20_000)}).status_code == 413
    assert a.post(P, json={"document": doc(notes="x" * 200_000)}).status_code == 413


def test_delete_needs_the_name(make_user, tmp_path):
    a = make_user()
    pid = a.post(P, json={"document": doc()}).json()["id"]
    up(a, pid)
    assert a.delete(f"{P}/{pid}").status_code == 422
    assert a.delete(f"{P}/{pid}?confirm=nope").status_code == 422
    assert a.delete(f"{P}/{pid}?confirm=Song").status_code == 204
    assert a.get(f"{P}/{pid}").status_code == 404 and not [f for f in tmp_path.rglob("*") if f.is_file()]


# ---- isolation and roles ----
def test_strangers_see_nothing(make_user):
    a, b = make_user("ada"), make_user("bob")
    pid = a.post(P, json={"document": doc()}).json()["id"]
    up(a, pid)
    cid = a.post(f"{P}/{pid}/comments", json={"body": "hi"}).json()["id"]
    assert b.get(P).json() == []
    for m, path, j in [
        ("GET", "", None),
        ("PUT", "", {"document": doc(), "base_revision": 1}),
        ("DELETE", "?confirm=Song", None),
        ("GET", "/media", None),
        ("GET", "/media/m1/content", None),
        ("GET", "/versions", None),
        ("GET", "/versions/1", None),
        ("POST", "/versions/1/restore", None),
        ("GET", "/members", None),
        ("GET", "/comments", None),
        ("POST", "/comments", {"body": "x"}),
        ("PATCH", f"/comments/{cid}", {"resolved": True}),
        ("GET", "/invitations", None),
        ("POST", "/invitations", {"email": "bob@example.com", "role": "EDITOR"}),
        ("GET", "/activity", None),
        ("DELETE", f"/members/{b.me['id']}", None),
    ]:
        assert b.request(m, f"{P}/{pid}{path}", json=j).status_code == 404, (m, path)
    assert up(b, pid).status_code == 404


def test_cross_project_ids_do_not_leak(make_user):
    """Being a member of one project must not open another one's media, comments or invitations through its own URL."""
    a, b = make_user("ada"), make_user("bob")
    pa, pb = (u.post(P, json={"document": doc()}).json()["id"] for u in (a, b))
    up(a, pa, cid="secret")
    c = a.post(f"{P}/{pa}/comments", json={"body": "hi"}).json()["id"]
    i = a.post(f"{P}/{pa}/invitations", json={"email": "z@example.com", "role": "VIEWER"}).json()["id"]
    assert b.get(f"{P}/{pb}/media/secret/content").status_code == 404
    assert b.delete(f"{P}/{pb}/comments/{c}").status_code == 404
    assert b.delete(f"{P}/{pb}/invitations/{i}").status_code == 404
    assert b.post(f"{P}/{pb}/comments", json={"body": "x", "parent_id": c}).status_code == 422


MATRIX = {  # role: save, upload, comment, invite, restore, delete
    "PRODUCER": (200, 201, 201, 201, 200, 403),
    "EDITOR": (200, 201, 201, 403, 403, 403),
    "RECORDING_ARTIST": (403, 201, 201, 403, 403, 403),
    "REVIEWER": (403, 403, 201, 403, 403, 403),
    "VIEWER": (403, 403, 403, 403, 403, 403),
}


@pytest.mark.parametrize("role", MATRIX)
def test_role_matrix(shared, role):
    _, pid, join = shared
    c = join(role)
    assert c.get(f"{P}/{pid}").json()["role"] == role
    got = (
        c.put(f"{P}/{pid}", json={"document": doc(name="Changed"), "base_revision": 1}).status_code,
        up(c, pid).status_code,
        c.post(f"{P}/{pid}/comments", json={"body": "x"}).status_code,
        c.post(f"{P}/{pid}/invitations", json={"email": "n@example.com", "role": "VIEWER"}).status_code,
        c.post(f"{P}/{pid}/versions/1/restore").status_code,
        c.delete(f"{P}/{pid}?confirm=Song").status_code,
    )
    assert got == MATRIX[role]


def test_recording_artist_may_only_add(shared):
    o, pid, join = shared
    d = o.get(f"{P}/{pid}").json()["document"]
    c = join("RECORDING_ARTIST")
    put = lambda x, r: c.put(f"{P}/{pid}", json={"document": x, "base_revision": r}).status_code  # noqa: E731
    take = {"id": "k1", "mediaId": "m1"}
    assert put({**d, "tracks": [{**d["tracks"][0], "takes": [take], "clips": [{"id": "c1"}]}, track("t2")], "media": {"m1": {}}}, 1) == 200
    now = c.get(f"{P}/{pid}").json()["document"]
    t0 = now["tracks"][0]
    assert put({**now, "tracks": [{**t0, "volume": -6}, now["tracks"][1]]}, 2) == 403
    assert put({**now, "tracks": [{**t0, "clips": []}, now["tracks"][1]]}, 2) == 403
    assert put({**now, "tracks": [{**t0, "takes": []}, now["tracks"][1]]}, 2) == 403
    assert put({**now, "tracks": [t0]}, 2) == 403
    assert put({**now, "tempo": 60}, 2) == 403


def test_roles_and_membership_changes(shared):
    o, pid, join = shared
    e, prod = join("EDITOR"), join("PRODUCER")
    uid, oid = e.me["id"], o.me["id"]
    assert e.patch(f"{P}/{pid}/members/{uid}", json={"role": "PRODUCER"}).status_code == 403
    assert prod.patch(f"{P}/{pid}/members/{uid}", json={"role": "PRODUCER"}).status_code == 403
    assert o.patch(f"{P}/{pid}/members/{uid}", json={"role": "OWNER"}).status_code == 422
    assert o.patch(f"{P}/{pid}/members/{uid}", json={"role": "VIEWER"}).status_code == 204
    assert e.get(f"{P}/{pid}").json()["role"] == "VIEWER"
    assert o.delete(f"{P}/{pid}/members/{oid}").status_code == 404
    assert prod.post(f"{P}/{pid}/invitations", json={"email": "q@example.com", "role": "PRODUCER"}).status_code == 403
    assert {m["email"] for m in e.get(f"{P}/{pid}/members").json()} == {"", "editor@example.com"}
    assert o.delete(f"{P}/{pid}/members/{uid}").status_code == 204
    assert e.get(f"{P}/{pid}").status_code == 404


def test_invitation_needs_both_secret_and_address(make_user):
    o, b, eve = make_user("owner"), make_user("bob"), make_user("eve")
    pid = o.post(P, json={"document": doc()}).json()["id"]
    inv = o.post(f"{P}/{pid}/invitations", json={"email": "Bob@example.com", "role": "EDITOR"}).json()
    assert "token" not in {k for k, v in o.get(f"{P}/{pid}/invitations").json()[0].items() if v}
    assert eve.post("/api/v1/invitations/accept", json={"token": inv["token"]}).status_code == 404
    assert b.post("/api/v1/invitations/accept", json={"token": "x" * 43}).status_code == 404
    assert b.post("/api/v1/invitations/preview", json={"token": inv["token"]}).json()["project_name"] == "Song"
    assert b.get(P).json() == []
    assert b.post("/api/v1/invitations/accept", json={"token": inv["token"]}).status_code == 200
    assert b.post("/api/v1/invitations/accept", json={"token": inv["token"]}).status_code == 404  # single use
    assert o.post(f"{P}/{pid}/invitations", json={"email": "bob@example.com", "role": "EDITOR"}).status_code == 409


def test_expired_invitation_and_session(make_user):
    o, b = make_user("owner"), make_user("bob")
    pid = o.post(P, json={"document": doc()}).json()["id"]
    inv = o.post(f"{P}/{pid}/invitations", json={"email": "bob@example.com", "role": "EDITOR"}).json()
    with engine().begin() as c:
        c.execute(text("update invitations set expires_at = now() - interval '1 second'"))
    assert b.post("/api/v1/invitations/accept", json={"token": inv["token"]}).status_code == 404
    with engine().begin() as c:
        c.execute(text("update sessions set expires_at = now() - interval '1 second'"))
    assert b.get("/api/v1/auth/me").status_code == 401


def test_comments(shared):
    o, pid, join = shared
    rv = join("REVIEWER")
    c = rv.post(f"{P}/{pid}/comments", json={"body": "Too loud", "time_sec": 12.5, "track_id": "t1", "kind": "review_request"}).json()
    assert (c["time_sec"], c["track_id"], c["kind"], c["author"]) == (12.5, "t1", "review_request", "reviewer")
    r = o.post(f"{P}/{pid}/comments", json={"body": "ok", "parent_id": c["id"]}).json()
    assert rv.delete(f"{P}/{pid}/comments/{r['id']}").status_code == 403
    assert o.patch(f"{P}/{pid}/comments/{c['id']}", json={"resolved": True}).status_code == 204
    assert o.get(f"{P}/{pid}/comments").json()[0]["resolved"] is True
    assert o.delete(f"{P}/{pid}/comments/{c['id']}").status_code == 204
    assert o.get(f"{P}/{pid}/comments").json() == []


# ---- media ----
def test_media_roundtrip(make_user):
    a = make_user()
    pid = a.post(P, json={"document": doc()}).json()["id"]
    w = wav(100_000)
    r = up(a, pid, w)
    assert r.status_code == 201 and r.json()["content_type"] == "audio/wav" and r.json()["size"] == len(w)
    assert up(a, pid, w).status_code == 200
    assert up(a, pid, wav(5)).status_code == 409
    g = a.get(f"{P}/{pid}/media/m1/content")
    assert (
        g.content == w
        and g.headers["cache-control"].startswith("private")
        and g.headers["x-content-type-options"] == "nosniff"
        and "attachment" in g.headers["content-disposition"]
    )
    with engine().connect() as c:  # no audio in the database
        assert c.scalar(text("select count(*) from information_schema.columns where table_schema='public' and data_type='bytea'")) == 0


def test_media_validation(make_user, monkeypatch):
    a = make_user()
    pid = a.post(P, json={"document": doc()}).json()["id"]
    assert up(a, pid, b"<script>alert(1)</script>" * 9).status_code == 415
    assert up(a, pid, b"").status_code == 415
    assert up(a, pid, cid="../../etc/passwd").status_code == 422
    assert up(a, pid, source="evil").status_code == 422
    monkeypatch.setattr(settings(), "max_upload_mb", 0.01)
    assert up(a, pid, wav(20_000)).status_code == 413
    assert up(a, pid, wav(200_000)).status_code == 413
    monkeypatch.setattr(settings(), "max_upload_mb", 10)
    monkeypatch.setattr(settings(), "user_quota_mb", 0.03)
    assert [up(a, pid, wav(10_000), cid=f"q{i}").status_code for i in range(2)] == [201, 413]


def test_sniffing_and_storage_keys(tmp_path):
    ok = {
        b"RIFF0000WAVE": "audio/wav",
        b"fLaC": "audio/flac",
        b"OggS": "audio/ogg",
        b"0000ftypM4A ": "audio/mp4",
        b"FORM0000AIFF": "audio/aiff",
        b"\x1aE\xdf\xa3": "audio/webm",
        b"ID3\x04": "audio/mpeg",
        b"\xff\xfb\x90\x00": "audio/mpeg",
        b"\xff\xf1\x50\x80": "audio/aac",
    }
    for k, v in ok.items():
        assert sniff_audio(k) == v
    for bad in (b"", b"MZ\x90\x00", b"PK\x03\x04", b"RIFF0000AVI ", b"\xff\xff"):
        assert sniff_audio(bad) is None
    s = LocalStorage(str(tmp_path))
    for key in ("../x", "/etc/passwd", "a/b", "../" * 8 + "etc"):
        with pytest.raises(ValueError):
            s.read(key)


def test_audit_trail_has_no_secrets(shared):
    o, pid, _ = shared
    o.post(f"{P}/{pid}/comments", json={"body": "private words"})
    up(o, pid)
    acts = [a["action"] for a in o.get(f"{P}/{pid}/activity").json()]
    assert "project.create" in acts and "media.upload" in acts
    with engine().connect() as c:
        blob = str(c.execute(text("select action, detail from audit_logs")).all())
    assert "correct horse" not in blob and "private words" not in blob and "take 1" not in blob


# ---- operations ----
def test_health_ready_and_headers(anon, monkeypatch):
    assert anon.get("/health").json() == {"status": "ok"}
    r = anon.get("/ready")
    assert r.status_code == 200 and r.json() == {"database": "ok", "storage": "ok"}
    assert "default-src 'self'" in r.headers["content-security-policy"]
    monkeypatch.setattr("wanger.app.storage", lambda: LocalStorage("/proc/nope"))
    assert anon.get("/ready").status_code == 503


def test_no_cors_grant(anon):
    r = anon.options("/api/v1/projects", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers


def test_static_files_do_not_escape(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from wanger.app import create_app

    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("INDEX")
    (tmp_path / "secret").write_text("SECRET")
    monkeypatch.setattr(settings(), "web_dir", str(web))
    c = TestClient(create_app())
    assert c.get("/projects").text == "INDEX"
    for p in ("/..%2fsecret", "/%2e%2e/secret", "/assets/..%2f..%2fsecret"):
        assert "SECRET" not in c.get(p).text
    assert c.get("/api/v1/nope").status_code == 404 and c.get("/assets/nope.js").status_code == 404
