from typing import Annotated

from fastapi import APIRouter, Cookie, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from ..config import settings
from ..models import LoginSession, Media, Project, User, now
from ..security import COOKIE, Db, Me, audit, client_ip, hash_password, sha, start_session, throttle, verify_password
from ..storage import storage

r = APIRouter(prefix="/auth", tags=["auth"])


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class Registration(Credentials):
    password: str = Field(min_length=10, max_length=256)
    display_name: str = Field(min_length=1, max_length=80)


class UserOut(BaseModel):
    id: str
    email: str
    display_name: str


class Password(BaseModel):
    password: str = Field(max_length=256)


def _out(u: User) -> UserOut:
    return UserOut(id=u.id, email=u.email, display_name=u.display_name)


def _cookie(res: Response, token: str) -> None:
    s = settings()
    res.set_cookie(COOKIE, token, max_age=s.session_days * 86400, httponly=True, secure=s.cookie_secure, samesite="lax", path="/api")


@r.post("/register", status_code=201)
def register(body: Registration, req: Request, res: Response, db: Db) -> UserOut:
    if not settings().registration_open:
        raise HTTPException(403, "Registration is closed on this server")
    throttle(db, f"reg:{client_ip(req)}", 20, 3600)
    u = User(
        email=body.email.lower(),
        display_name=body.display_name.strip() or body.email.split("@")[0],
        password_hash=hash_password(body.password),
    )
    db.add(u)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "An account with this email already exists") from None
    token = start_session(db, u)
    audit(db, "auth.register", u)
    db.commit()
    _cookie(res, token)
    return _out(u)


@r.post("/login")
def login(body: Credentials, req: Request, res: Response, db: Db) -> UserOut:
    email = body.email.lower()
    throttle(db, f"login:{client_ip(req)}:{email}", 10, 900)
    throttle(db, f"login-ip:{client_ip(req)}", 100, 900)
    u = db.scalar(select(User).where(User.email == email))
    if not verify_password(body.password, u.password_hash if u else None) or not u:
        audit(db, "auth.login_failed", u)
        db.commit()
        raise HTTPException(401, "Wrong email or password")
    db.execute(delete(LoginSession).where(LoginSession.user_id == u.id, LoginSession.expires_at < now()))
    token = start_session(db, u)
    audit(db, "auth.login", u)
    db.commit()
    _cookie(res, token)
    return _out(u)


@r.post("/logout", status_code=204)
def logout(res: Response, db: Db, wanger_session: Annotated[str | None, Cookie()] = None) -> None:
    if wanger_session:
        db.execute(delete(LoginSession).where(LoginSession.token_hash == sha(wanger_session)))
        db.commit()
    res.delete_cookie(COOKIE, path="/api")


@r.get("/me")
def me(user: Me) -> UserOut:
    return _out(user)


@r.delete("/me", status_code=204)
def delete_account(body: Password, res: Response, user: Me, db: Db) -> None:
    """Deletes the account, every project it owns, and their audio."""
    throttle(db, f"del:{user.id}", 5, 900)
    if not verify_password(body.password, user.password_hash):
        raise HTTPException(403, "Wrong password")
    keys = list(db.scalars(select(Media.storage_key).join(Project, Project.id == Media.project_id).where(Project.owner_id == user.id)))
    audit(db, "auth.delete_account", user)
    db.delete(user)
    db.commit()
    for k in keys:
        storage().delete(k)
    res.delete_cookie(COOKIE, path="/api")
