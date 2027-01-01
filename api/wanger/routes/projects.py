import json
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select

from ..config import settings
from ..models import Media, Member, Project, ProjectVersion, User, now
from ..security import ADD_AUDIO, ANY, MANAGE, Db, Me, Role, access, audit
from ..storage import storage

r = APIRouter(prefix="/projects", tags=["projects"])
STATUSES = {"DRAFT", "IN_PROGRESS", "IN_REVIEW", "READY_TO_EXPORT", "COMPLETED", "ARCHIVED"}


class Create(BaseModel):
    document: dict[str, Any]
    label: str = Field("", max_length=200)


class Save(Create):
    base_revision: int = Field(ge=1)


class Saved(BaseModel):
    id: str
    revision: int


class Opened(Saved):
    document: dict[str, Any]
    role: Role


class Listed(BaseModel):
    id: str
    name: str
    role: Role
    status: str
    revision: int
    tempo: float | None
    owner: str
    updated_at: datetime


class Version(BaseModel):
    revision: int
    label: str
    author: str
    created_at: datetime


def check_document(d: dict[str, Any]) -> dict[str, Any]:
    """Structural limits only; the editor sanitises every field again when it opens a document."""
    d = {k: v for k, v in d.items() if k != "cloud"}
    try:
        text = json.dumps(d, allow_nan=False)
    except (ValueError, RecursionError):
        raise HTTPException(422, "The project contains invalid numbers") from None
    if len(text) > settings().max_document_mb * 1_000_000:
        raise HTTPException(413, "The project document is too large")
    if not isinstance(d.get("name"), str) or not d["name"].strip() or len(d["name"]) > 200:
        raise HTTPException(422, "The project needs a name of at most 200 characters")
    tracks = d.get("tracks")
    if not isinstance(tracks, list) or len(tracks) > 500 or not all(isinstance(t, dict) and isinstance(t.get("id"), str) for t in tracks):
        raise HTTPException(422, "Invalid track list")
    if "\\u0000" in text.replace("\\\\", ""):  # PostgreSQL cannot store NUL characters
        raise HTTPException(422, "Invalid characters")
    return d


def meta(p: Project, d: dict[str, Any]) -> None:
    p.name = d["name"].strip()
    p.status = d["status"] if d.get("status") in STATUSES else "DRAFT"
    t = d.get("tempo")
    p.tempo = float(t) if isinstance(t, int | float) and 1 <= t <= 1000 else None


def only_adds_recordings(old: dict[str, Any], new: dict[str, Any]) -> bool:
    """A recording artist may add takes and tracks but may not change anybody's mix, clips on untouched tracks, or settings."""
    free = {"tracks", "media", "modifiedAt", "revision", "loop", "metronome"}
    if {k: v for k, v in old.items() if k not in free} != {k: v for k, v in new.items() if k not in free}:
        return False
    if any(new.get("media", {}).get(k) != v for k, v in old.get("media", {}).items()):
        return False
    after = {t["id"]: t for t in new["tracks"]}
    for t in old["tracks"]:
        n = after.get(t["id"])
        if n is None:
            return False
        loose = {"clips", "takes", "armed", "monitor"}
        if {k: v for k, v in t.items() if k not in loose} != {k: v for k, v in n.items() if k not in loose}:
            return False
        had, has = t.get("takes") or [], n.get("takes") or []
        if any(k not in has for k in had) or (t.get("clips") != n.get("clips") and len(has) <= len(had)):
            return False
    return True


def latest(db: Db, p: Project) -> ProjectVersion:
    return db.scalars(select(ProjectVersion).where(ProjectVersion.project_id == p.id, ProjectVersion.revision == p.revision)).one()


def add_version(db: Db, p: Project, user: User, doc: dict[str, Any], label: str) -> None:
    p.revision += 1
    p.updated_at = now()
    meta(p, doc)
    db.add(ProjectVersion(project_id=p.id, revision=p.revision, label=label, author_id=user.id, document=doc))


@r.get("")
def list_projects(user: Me, db: Db) -> list[Listed]:
    q = (
        select(Project, Member.role, User.display_name)
        .join(Member, Member.project_id == Project.id)
        .join(User, User.id == Project.owner_id)
    )
    rows = db.execute(q.where(Member.user_id == user.id).order_by(Project.updated_at.desc()).limit(500))
    return [
        Listed(id=p.id, name=p.name, role=Role(role), status=p.status, revision=p.revision, tempo=p.tempo, owner=o, updated_at=p.updated_at)
        for p, role, o in rows
    ]


@r.post("", status_code=201)
def create(body: Create, user: Me, db: Db) -> Saved:
    d = check_document(body.document)
    p = Project(owner_id=user.id, revision=1)
    meta(p, d)
    db.add(p)
    db.flush()
    db.add(Member(project_id=p.id, user_id=user.id, role=Role.OWNER))
    db.add(ProjectVersion(project_id=p.id, revision=1, label=body.label, author_id=user.id, document=d))
    audit(db, "project.create", user, p.id)
    db.commit()
    return Saved(id=p.id, revision=1)


@r.get("/{pid}")
def read(pid: str, user: Me, db: Db) -> Opened:
    p, role = access(db, user, pid, ANY)
    return Opened(id=p.id, revision=p.revision, role=role, document=latest(db, p).document)


@r.put("/{pid}")
def save(pid: str, body: Save, user: Me, db: Db) -> Saved:
    p, role = access(db, user, pid, ADD_AUDIO, lock=True)
    if body.base_revision != p.revision:
        raise HTTPException(409, {"message": "Someone else saved a newer version", "revision": p.revision})
    d = check_document(body.document)
    if role is Role.RECORDING_ARTIST and not only_adds_recordings(latest(db, p).document, d):
        raise HTTPException(403, "Recording artists can add recordings but not change the mix or other parts")
    add_version(db, p, user, d, body.label)
    audit(db, "project.save", user, p.id, revision=p.revision)
    db.commit()
    return Saved(id=p.id, revision=p.revision)


@r.delete("/{pid}", status_code=204)
def remove(pid: str, user: Me, db: Db, confirm: str = Query(max_length=200)) -> None:
    p, _ = access(db, user, pid, {Role.OWNER}, lock=True)
    if confirm.strip() != p.name:
        raise HTTPException(422, "Type the exact project name to confirm deletion")
    keys = list(db.scalars(select(Media.storage_key).where(Media.project_id == pid)))
    audit(db, "project.delete", user, pid)
    db.delete(p)
    db.commit()
    for k in keys:
        storage().delete(k)


@r.get("/{pid}/versions")
def versions(pid: str, user: Me, db: Db) -> list[Version]:
    access(db, user, pid, ANY)
    q = select(ProjectVersion.revision, ProjectVersion.label, User.display_name, ProjectVersion.created_at).outerjoin(
        User, User.id == ProjectVersion.author_id
    )
    rows = db.execute(q.where(ProjectVersion.project_id == pid).order_by(ProjectVersion.revision.desc()).limit(500))
    return [Version(revision=a, label=b, author=c or "–", created_at=d) for a, b, c, d in rows]


@r.get("/{pid}/versions/{rev}")
def version(pid: str, rev: int, user: Me, db: Db) -> Opened:
    _, role = access(db, user, pid, ANY)
    v = db.scalar(select(ProjectVersion).where(ProjectVersion.project_id == pid, ProjectVersion.revision == rev))
    if not v:
        raise HTTPException(404, "Version not found")
    return Opened(id=pid, revision=rev, role=role, document=v.document)


@r.post("/{pid}/versions/{rev}/restore")
def restore(pid: str, rev: int, user: Me, db: Db) -> Saved:
    """Restoring appends a copy of the old version as the newest one; nothing in between is lost."""
    p, _ = access(db, user, pid, MANAGE, lock=True)
    v = db.scalar(select(ProjectVersion).where(ProjectVersion.project_id == pid, ProjectVersion.revision == rev))
    if not v:
        raise HTTPException(404, "Version not found")
    add_version(db, p, user, v.document, f"Restored #{rev}")
    audit(db, "project.restore", user, pid, revision=rev)
    db.commit()
    return Saved(id=pid, revision=p.revision)
