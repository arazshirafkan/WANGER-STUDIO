import secrets
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select

from ..models import Comment, Invitation, Member, Project, User, now
from ..security import ANY, COMMENT, MANAGE, Db, Me, Role, access, audit, sha, throttle

r = APIRouter(tags=["collaboration"])
Grantable = Literal["PRODUCER", "EDITOR", "RECORDING_ARTIST", "REVIEWER", "VIEWER"]


class MemberOut(BaseModel):
    user_id: str
    email: str
    display_name: str
    role: Role


class RoleIn(BaseModel):
    role: Grantable


class InviteIn(RoleIn):
    email: EmailStr


class InviteOut(BaseModel):
    id: str
    email: str
    role: Role
    expires_at: datetime
    token: str | None = None


class TokenIn(BaseModel):
    token: str = Field(min_length=20, max_length=100)


class InvitePreview(BaseModel):
    project_id: str
    project_name: str
    role: Role


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    kind: Literal["comment", "review_request"] = "comment"
    track_id: str | None = Field(None, max_length=64)
    time_sec: float | None = Field(None, ge=0, le=86400)
    parent_id: str | None = None


class Resolve(BaseModel):
    resolved: bool


class CommentOut(BaseModel):
    id: str
    author: str
    author_id: str | None
    body: str
    kind: str
    track_id: str | None
    time_sec: float | None
    parent_id: str | None
    resolved: bool
    created_at: datetime


@r.get("/projects/{pid}/members")
def members(pid: str, user: Me, db: Db) -> list[MemberOut]:
    _, role = access(db, user, pid, ANY)
    rows = db.execute(
        select(User, Member.role).join(Member, Member.user_id == User.id).where(Member.project_id == pid).order_by(Member.created_at)
    )
    # Email addresses are only shown to people who manage membership, and to their owner.
    return [
        MemberOut(user_id=u.id, email=u.email if role in MANAGE or u.id == user.id else "", display_name=u.display_name, role=Role(x))
        for u, x in rows
    ]


@r.patch("/projects/{pid}/members/{uid}", status_code=204)
def set_role(pid: str, uid: str, body: RoleIn, user: Me, db: Db) -> None:
    access(db, user, pid, {Role.OWNER})
    m = db.get(Member, (pid, uid))
    if not m or m.role == Role.OWNER:
        raise HTTPException(404, "Member not found")
    audit(db, "member.role", user, pid, member=uid, role=body.role)
    m.role = body.role
    db.commit()


@r.delete("/projects/{pid}/members/{uid}", status_code=204)
def remove_member(pid: str, uid: str, user: Me, db: Db) -> None:
    access(db, user, pid, ANY if uid == user.id else {Role.OWNER})
    m = db.get(Member, (pid, uid))
    if not m or m.role == Role.OWNER:
        raise HTTPException(404, "Member not found")
    db.delete(m)
    audit(db, "member.remove", user, pid, member=uid)
    db.commit()


@r.get("/projects/{pid}/invitations")
def invitations(pid: str, user: Me, db: Db) -> list[InviteOut]:
    access(db, user, pid, MANAGE)
    q = select(Invitation).where(Invitation.project_id == pid, Invitation.expires_at > now()).order_by(Invitation.created_at)
    return [InviteOut(id=i.id, email=i.email, role=Role(i.role), expires_at=i.expires_at) for i in db.scalars(q)]


@r.post("/projects/{pid}/invitations", status_code=201)
def invite(pid: str, body: InviteIn, user: Me, db: Db) -> InviteOut:
    """Returns the secret once. The inviter passes the link on; the server sends no email."""
    _, role = access(db, user, pid, MANAGE)
    if body.role == Role.PRODUCER and role is not Role.OWNER:
        raise HTTPException(403, "Only the owner can invite producers")
    throttle(db, f"invite:{user.id}", 50, 3600)
    email = body.email.lower()
    if db.scalar(select(Member.user_id).join(User, User.id == Member.user_id).where(Member.project_id == pid, User.email == email)):
        raise HTTPException(409, "This person is already in the project")
    for old in db.scalars(select(Invitation).where(Invitation.project_id == pid, Invitation.email == email)):
        db.delete(old)
    token = secrets.token_urlsafe(32)
    i = Invitation(
        project_id=pid, email=email, role=body.role, token_hash=sha(token), invited_by=user.id, expires_at=now() + timedelta(days=14)
    )
    db.add(i)
    audit(db, "member.invite", user, pid, role=body.role)
    db.commit()
    return InviteOut(id=i.id, email=i.email, role=Role(i.role), expires_at=i.expires_at, token=token)


@r.delete("/projects/{pid}/invitations/{iid}", status_code=204)
def withdraw(pid: str, iid: str, user: Me, db: Db) -> None:
    access(db, user, pid, MANAGE)
    i = db.get(Invitation, iid)
    if not i or i.project_id != pid:
        raise HTTPException(404, "Invitation not found")
    db.delete(i)
    db.commit()


def _invite(db: Db, user: User, token: str) -> tuple[Invitation, Project]:
    # The secret AND the address must match: account emails are not verified, so neither is enough alone.
    throttle(db, f"accept:{user.id}", 30, 900)
    i = db.scalar(select(Invitation).where(Invitation.token_hash == sha(token), Invitation.expires_at > now()))
    if not i or i.email != user.email:
        raise HTTPException(404, "This invitation is not valid for your account, or it has expired")
    return i, db.get_one(Project, i.project_id)


@r.post("/invitations/preview")
def preview(body: TokenIn, user: Me, db: Db) -> InvitePreview:
    i, p = _invite(db, user, body.token)
    return InvitePreview(project_id=p.id, project_name=p.name, role=Role(i.role))


@r.post("/invitations/accept")
def accept(body: TokenIn, user: Me, db: Db) -> InvitePreview:
    i, p = _invite(db, user, body.token)
    if not db.get(Member, (p.id, user.id)):
        db.add(Member(project_id=p.id, user_id=user.id, role=i.role))
    out = InvitePreview(project_id=p.id, project_name=p.name, role=Role(i.role))
    db.delete(i)
    audit(db, "member.join", user, p.id, role=i.role)
    db.commit()
    return out


@r.get("/projects/{pid}/comments")
def comments(pid: str, user: Me, db: Db) -> list[CommentOut]:
    access(db, user, pid, ANY)
    rows = db.execute(
        select(Comment, User.display_name)
        .outerjoin(User, User.id == Comment.author_id)
        .where(Comment.project_id == pid)
        .order_by(Comment.created_at)
        .limit(2000)
    )
    return [CommentOut(**{k: getattr(c, k) for k in CommentOut.model_fields if k != "author"}, author=n or "–") for c, n in rows]


@r.post("/projects/{pid}/comments", status_code=201)
def comment(pid: str, body: CommentIn, user: Me, db: Db) -> CommentOut:
    access(db, user, pid, COMMENT)
    if body.parent_id:
        parent = db.get(Comment, body.parent_id)
        if not parent or parent.project_id != pid or parent.parent_id:
            raise HTTPException(422, "The comment you replied to no longer exists")
    c = Comment(project_id=pid, author_id=user.id, **{**body.model_dump(), "body": body.body.replace("\x00", "")})
    db.add(c)
    db.commit()
    return CommentOut(**{k: getattr(c, k) for k in CommentOut.model_fields if k != "author"}, author=user.display_name)


def _comment(db: Db, pid: str, cid: str) -> Comment:
    c = db.get(Comment, cid)
    if not c or c.project_id != pid:
        raise HTTPException(404, "Comment not found")
    return c


@r.patch("/projects/{pid}/comments/{cid}", status_code=204)
def resolve(pid: str, cid: str, body: Resolve, user: Me, db: Db) -> None:
    access(db, user, pid, COMMENT)
    _comment(db, pid, cid).resolved = body.resolved
    db.commit()


@r.delete("/projects/{pid}/comments/{cid}", status_code=204)
def delete_comment(pid: str, cid: str, user: Me, db: Db) -> None:
    _, role = access(db, user, pid, COMMENT)
    c = _comment(db, pid, cid)
    if c.author_id != user.id and role is not Role.OWNER:
        raise HTTPException(403, "Only the author or the owner can delete a comment")
    db.delete(c)
    db.commit()


@r.get("/projects/{pid}/activity")
def activity(pid: str, user: Me, db: Db) -> list[dict[str, object]]:
    from ..models import AuditLog

    access(db, user, pid, MANAGE)
    rows = db.execute(
        select(AuditLog, User.display_name)
        .outerjoin(User, User.id == AuditLog.user_id)
        .where(AuditLog.project_id == pid)
        .order_by(AuditLog.id.desc())
        .limit(200)
    )
    return [{"action": a.action, "by": n or "–", "detail": a.detail, "at": a.created_at} for a, n in rows]
