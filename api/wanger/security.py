import hashlib
import secrets
from datetime import timedelta
from enum import StrEnum
from typing import Annotated, Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Cookie, Depends, Header, HTTPException, Request
from sqlalchemy import case, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import AuditLog, LoginSession, Member, Project, Throttle, User, now

COOKIE = "wanger_session"
_ph = PasswordHasher()
_DUMMY = _ph.hash("timing-equaliser")


class Role(StrEnum):
    OWNER = "OWNER"
    PRODUCER = "PRODUCER"
    EDITOR = "EDITOR"
    RECORDING_ARTIST = "RECORDING_ARTIST"
    REVIEWER = "REVIEWER"
    VIEWER = "VIEWER"


EDIT = {Role.OWNER, Role.PRODUCER, Role.EDITOR}
ADD_AUDIO = EDIT | {Role.RECORDING_ARTIST}
MANAGE = {Role.OWNER, Role.PRODUCER}
COMMENT = ADD_AUDIO | {Role.REVIEWER}
ANY = set(Role)


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def hash_password(p: str) -> str:
    return _ph.hash(p)


def verify_password(p: str, hashed: str | None) -> bool:
    """Runs argon2 even for unknown accounts so response time does not reveal which emails exist."""
    try:
        return _ph.verify(hashed or _DUMMY, p) and hashed is not None
    except (VerificationError, InvalidHashError):
        return False


def start_session(db: Session, user: User) -> str:
    token = secrets.token_urlsafe(32)
    db.add(LoginSession(token_hash=sha(token), user_id=user.id, expires_at=now() + timedelta(days=settings().session_days)))
    return token


def csrf(request: Request, x_wanger_client: Annotated[str | None, Header()] = None) -> None:
    """A custom header cannot be sent cross-origin without a CORS grant, and this API grants none."""
    if request.method not in ("GET", "HEAD", "OPTIONS") and not x_wanger_client:
        raise HTTPException(403, "Missing X-Wanger-Client header")


def current_user(db: Annotated[Session, Depends(get_db)], wanger_session: Annotated[str | None, Cookie()] = None) -> User:
    row = wanger_session and db.scalar(
        select(LoginSession).where(LoginSession.token_hash == sha(wanger_session), LoginSession.expires_at > now())
    )
    user = db.get(User, row.user_id) if row else None
    if not user:
        raise HTTPException(401, "Sign in to continue")
    return user


Db = Annotated[Session, Depends(get_db)]
Me = Annotated[User, Depends(current_user)]


def access(db: Session, user: User, project_id: str, allowed: set[Role], lock: bool = False) -> tuple[Project, Role]:
    """The single authorisation gate for project data. Non-members get 404 so project ids cannot be probed."""
    q = (
        select(Project, Member.role)
        .join(Member, Member.project_id == Project.id)
        .where(Project.id == project_id, Member.user_id == user.id)
    )
    row = db.execute(q.with_for_update(of=Project) if lock else q).first()
    if not row:
        raise HTTPException(404, "Project not found")
    role = Role(row[1])
    if role not in allowed:
        raise HTTPException(403, "Your role in this project does not allow this")
    return row[0], role


def throttle(db: Session, key: str, limit: int, seconds: int) -> None:
    """Fixed-window counter in the database, so it holds across worker processes."""
    k, t = sha(key), now()
    fresh = Throttle.window_start > t - timedelta(seconds=seconds)
    stmt = insert(Throttle).values(key=k, window_start=t, count=1)
    stmt = stmt.on_conflict_do_update(
        index_elements=["key"],
        set_={"count": case((fresh, Throttle.count + 1), else_=1), "window_start": case((fresh, Throttle.window_start), else_=t)},
    ).returning(Throttle.count)
    n = db.scalar(stmt)
    db.commit()
    if n and n > limit:
        raise HTTPException(429, "Too many attempts. Wait a few minutes and try again.")


def client_ip(r: Request) -> str:
    return r.client.host if r.client else "?"


def audit(db: Session, action: str, user: User | None, project_id: str | None = None, **detail: Any) -> None:
    """Never pass passwords, tokens, file contents or comment text here."""
    db.add(AuditLog(action=action, user_id=user.id if user else None, project_id=project_id, detail=detail))
