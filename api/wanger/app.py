import logging
from pathlib import Path

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from sqlalchemy import text

from .config import settings
from .routes import assist, auth, collab, media, projects
from .security import Db, csrf
from .storage import storage

log = logging.getLogger("wanger")
CSP = (
    "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
    "media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
)


def create_app() -> FastAPI:
    app = FastAPI(title="Wanger Studio API", version="0.1.0", docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
    v1 = APIRouter(prefix="/api/v1", dependencies=[Depends(csrf)])
    for m in (auth, projects, media, collab, assist):
        v1.include_router(m.r)
    app.include_router(v1)

    @app.middleware("http")
    async def guard(req: Request, call_next):  # type: ignore[no-untyped-def]
        n = req.headers.get("content-length", "")
        cap = (settings().max_upload_mb if req.url.path.endswith("/media") else settings().max_document_mb) * 1_000_000 + 100_000
        if req.method in ("POST", "PUT", "PATCH", "DELETE") and req.url.path.startswith("/api/"):
            if "chunked" in req.headers.get("transfer-encoding", ""):
                return JSONResponse({"detail": "Content-Length is required"}, 411)
            if n.isdigit() and int(n) > cap:
                return JSONResponse({"detail": "The request is too large"}, 413)
        res: Response = await call_next(req)
        h = res.headers
        h["X-Content-Type-Options"] = "nosniff"
        h["Referrer-Policy"] = "no-referrer"
        h["Permissions-Policy"] = "microphone=(self), midi=(self), camera=(), geolocation=()"
        if not req.url.path.startswith("/api/docs"):
            h["Content-Security-Policy"] = CSP
        if settings().cookie_secure:
            h["Strict-Transport-Security"] = "max-age=31536000"
        if req.url.path.startswith("/api/") and "cache-control" not in h:
            h["Cache-Control"] = "no-store"
        return res

    @app.get("/health", tags=["ops"])
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/ready", tags=["ops"])
    def ready(db: Db) -> JSONResponse:
        out = {}
        for name, f in (("database", lambda: db.execute(text("SELECT 1"))), ("storage", lambda: storage().check())):
            try:
                f()
                out[name] = "ok"
            except Exception:
                log.exception("%s is not ready", name)
                out[name] = "error"
        return JSONResponse(out, 200 if set(out.values()) == {"ok"} else 503)

    if web := settings().web_dir:
        root = Path(web).resolve()

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> Response:
            f = (root / path).resolve()
            if path.startswith("api/"):
                return JSONResponse({"detail": "Not found"}, 404)
            if f.is_relative_to(root) and f.is_file():
                return FileResponse(
                    f, headers={"Cache-Control": "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"}
                )
            if path.startswith("assets/"):
                return JSONResponse({"detail": "Not found"}, 404)
            return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})

    return app


app = create_app()
