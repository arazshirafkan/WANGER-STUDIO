import hashlib
import re
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Form, HTTPException, UploadFile
from fastapi.responses import RedirectResponse, Response, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from ..config import settings
from ..models import Media, Project, User, new_id
from ..security import ADD_AUDIO, ANY, Db, Me, access, audit
from ..storage import sniff_audio, storage

r = APIRouter(prefix="/projects/{pid}/media", tags=["media"])


class MediaOut(BaseModel):
    client_id: str
    name: str
    source: str
    content_type: str
    size: int
    sha256: str


def _out(m: Media) -> MediaOut:
    return MediaOut(client_id=m.client_id, name=m.name, source=m.source, content_type=m.content_type, size=m.size, sha256=m.sha256)


@r.get("")
def list_media(pid: str, user: Me, db: Db) -> list[MediaOut]:
    access(db, user, pid, ANY)
    return [_out(m) for m in db.scalars(select(Media).where(Media.project_id == pid).order_by(Media.created_at))]


@r.post("", status_code=201)
def upload(
    pid: str,
    user: Me,
    db: Db,
    res: Response,
    file: UploadFile,
    client_id: Annotated[str, Form(max_length=64)],
    name: Annotated[str, Form(max_length=300)],
    source: Annotated[Literal["import", "recording", "derived", "library", "reference"], Form()] = "import",
) -> MediaOut:
    p, _ = access(db, user, pid, ADD_AUDIO)
    if not re.fullmatch(r"[\w-]{1,64}", client_id):
        raise HTTPException(422, "Invalid media id")
    limit = settings().max_upload_mb * 1_000_000
    h, size, f = hashlib.sha256(), 0, file.file
    head = f.read(16)
    f.seek(0)
    while b := f.read(1 << 20):
        size += len(b)
        if size > limit:
            raise HTTPException(413, f"Files can be at most {settings().max_upload_mb} MB")
        h.update(b)
    kind = sniff_audio(head)
    if not kind:
        raise HTTPException(415, "This is not a supported audio file")
    digest = h.hexdigest()
    old = db.scalar(select(Media).where(Media.project_id == pid, Media.client_id == client_id))
    if old:  # media is immutable: a retry succeeds, a different file under the same id does not
        if old.sha256 != digest:
            raise HTTPException(409, "A different file already uses this id")
        res.status_code = 200
        return _out(old)
    # Lock the owner row so parallel uploads cannot slip past the quota together.
    db.execute(select(User.id).where(User.id == p.owner_id).with_for_update())
    used = (
        db.scalar(
            select(func.coalesce(func.sum(Media.size), 0))
            .join(Project, Project.id == Media.project_id)
            .where(Project.owner_id == p.owner_id)
        )
        or 0
    )
    if used + size > settings().user_quota_mb * 1_000_000:
        raise HTTPException(413, "The project owner's storage is full")
    mid = new_id()
    m = Media(
        id=mid,
        project_id=pid,
        client_id=client_id,
        name=name.replace("\x00", ""),
        source=source,
        content_type=kind,
        size=size,
        sha256=digest,
        storage_key=f"{pid}/{mid}",
        uploaded_by=user.id,
    )
    f.seek(0)
    storage().put(m.storage_key, f, kind)
    try:
        db.add(m)
        audit(db, "media.upload", user, pid, bytes=size, type=kind)
        db.commit()
    except IntegrityError:
        db.rollback()
        storage().delete(f"{pid}/{mid}")
        raise HTTPException(409, "This file was uploaded at the same time by someone else") from None
    return _out(m)


@r.get("/{client_id}/content")
def download(pid: str, client_id: str, user: Me, db: Db) -> Response:
    access(db, user, pid, ANY)
    m = db.scalar(select(Media).where(Media.project_id == pid, Media.client_id == client_id))
    if not m:
        raise HTTPException(404, "File not found")
    if url := storage().signed_url(m.storage_key):
        return RedirectResponse(url, 307, headers={"Cache-Control": "no-store"})
    try:
        body = storage().read(m.storage_key)
    except Exception as e:
        raise HTTPException(502, "The stored file could not be read") from e
    return StreamingResponse(
        body,
        media_type=m.content_type,
        headers={
            "Content-Length": str(m.size),
            "Cache-Control": "private, max-age=3600",
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(m.name, safe='')}",
        },
    )
