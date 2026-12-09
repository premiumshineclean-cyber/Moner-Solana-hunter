# Production image: the app plus the Atlas CLI for the pre-deploy migration step.
# Pin ATLAS_IMAGE to a release tag (https://hub.docker.com/r/arigaio/atlas/tags) for reproducible builds.
ARG ATLAS_IMAGE=arigaio/atlas:latest
FROM ${ATLAS_IMAGE} AS atlas

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY --from=atlas /atlas /usr/local/bin/atlas
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY hunter ./hunter
COPY web ./web
COPY trader ./trader
COPY trader_web ./trader_web
COPY schema ./schema
COPY migrations ./migrations
COPY scripts ./scripts
COPY atlas.hcl ./
# Unprivileged user. A Railway volume mounts as root: when running on SQLite at /data
# (no DATABASE_URL), set the service variable RAILWAY_RUN_UID=0 so the volume is writable.
RUN useradd --system --uid 10001 app && mkdir -p /app/data && chown app /app/data
USER app
# One image, two services: APP_MODULE=trader.app:app runs Moner Trade Bot (Pocket Option signals).
ENV APP_MODULE=hunter.app:app
EXPOSE 8080 8081
# exec: uvicorn becomes PID 1 and receives SIGTERM, so shutdown drains in-flight work.
CMD ["sh", "-c", "exec uvicorn ${APP_MODULE} --host 0.0.0.0 --port ${PORT:-8080} --proxy-headers --forwarded-allow-ips='*' --timeout-graceful-shutdown 20"]
