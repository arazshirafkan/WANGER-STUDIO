# One image: the API, which also serves the built web app from the same origin.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 WEB_DIR=/srv/web STORAGE_DIR=/data/media
WORKDIR /srv/api
COPY api/pyproject.toml ./
COPY api/wanger ./wanger
RUN pip install --no-cache-dir .
COPY api/alembic.ini ./
COPY api/migrations ./migrations
COPY --from=web /web/dist /srv/web
RUN useradd --uid 10001 --no-create-home wanger && mkdir -p /data/media && chown -R wanger /data
USER wanger
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=4)"]
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn wanger.app:app --host 0.0.0.0 --port 8000 --workers ${WEB_CONCURRENCY:-2}"]
