#!/usr/bin/env sh
# Railway pre-deploy step: apply pending Atlas migrations before the new release takes traffic.
# Without DATABASE_URL the app runs on SQLite, which creates its own schema: nothing to do.
set -eu
if [ -z "${DATABASE_URL:-}" ]; then
  echo "migrate: DATABASE_URL not set, SQLite mode, skipping"
  exit 0
fi
url="$DATABASE_URL"
case "$url" in
  *sslmode=*) ;;
  # Railway's private network (*.railway.internal) does not speak TLS; public proxies do.
  *.railway.internal*) case "$url" in *\?*) url="$url&sslmode=disable" ;; *) url="$url?sslmode=disable" ;; esac ;;
esac
DATABASE_URL="$url" exec atlas migrate apply --env railway
