import time
from datetime import datetime

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..ai.advice import Advice, Context, ask, providers
from ..ai.base import ProviderError
from ..config import settings
from ..models import AiRun, Media, Project, User, now
from ..security import Db, Me

r = APIRouter(tags=["assistant"])
STATUS = {"timeout": 504, "rate_limited": 503, "unavailable": 502, "refused": 422, "bad_output": 502, "config": 502}


class Ask(BaseModel):
    provider: str
    model: str
    question: str = Field(min_length=1, max_length=2000)
    language: str = Field("en", max_length=5)
    context: Context


class Usage(BaseModel):
    input_tokens: int
    output_tokens: int


class Reply(Advice):
    run_id: str
    provider: str
    model: str
    usage: Usage
    ai_generated: bool = True


def _used(db: Db, user: User) -> int:
    first = now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return db.scalar(select(func.count()).select_from(AiRun).where(AiRun.user_id == user.id, AiRun.created_at >= first)) or 0


@r.get("/ai/status")
def status(user: Me, db: Db) -> dict[str, object]:
    ps = providers()
    return {
        "enabled": bool(ps),
        "providers": [{"id": p.id, "models": p.models} for p in ps.values()],
        "monthly_limit": settings().ai_monthly_limit,
        "used_this_month": _used(db, user),
    }


@r.post("/ai/assist")
def assist(body: Ask, user: Me, db: Db) -> Reply:
    p = providers().get(body.provider)
    if not p:
        raise HTTPException(503, "This AI provider is not configured on the server")
    if body.model not in p.models:
        raise HTTPException(422, "This model is not enabled on the server")
    db.execute(select(User.id).where(User.id == user.id).with_for_update())  # count and reserve atomically
    if _used(db, user) >= settings().ai_monthly_limit:
        raise HTTPException(429, "You have used all AI requests for this month")
    run = AiRun(user_id=user.id, provider=p.id, model=body.model)
    db.add(run)
    db.commit()  # releases the lock; the provider call holds no transaction
    t0 = time.monotonic()
    try:
        advice, c = ask(p, body.model, body.question, body.language, body.context)
        run.status, run.model, run.input_tokens, run.output_tokens = "ok", c.model[:80], c.input_tokens, c.output_tokens
    except ProviderError as e:
        run.status, run.input_tokens, run.output_tokens = e.kind, e.input_tokens, e.output_tokens
        raise HTTPException(STATUS[e.kind], str(e)) from e
    except Exception:
        run.status = "error"
        raise
    finally:
        run.latency_ms = int((time.monotonic() - t0) * 1000)
        db.commit()
    return Reply(
        **advice.model_dump(),
        run_id=run.id,
        provider=p.id,
        model=c.model,
        usage=Usage(input_tokens=c.input_tokens, output_tokens=c.output_tokens),
    )


class RunOut(BaseModel):
    provider: str
    model: str
    status: str
    input_tokens: int
    output_tokens: int
    created_at: datetime


@r.get("/usage")
def usage(user: Me, db: Db) -> dict[str, object]:
    stored = (
        db.scalar(
            select(func.coalesce(func.sum(Media.size), 0)).join(Project, Project.id == Media.project_id).where(Project.owner_id == user.id)
        )
        or 0
    )
    runs = db.scalars(select(AiRun).where(AiRun.user_id == user.id).order_by(AiRun.created_at.desc()).limit(50))
    return {
        "storage_bytes": int(stored),
        "storage_quota_bytes": settings().user_quota_mb * 1_000_000,
        "ai_used": _used(db, user),
        "ai_limit": settings().ai_monthly_limit,
        "ai_runs": [RunOut.model_validate(x, from_attributes=True) for x in runs],
    }
