#!/usr/bin/env bash
# Drift detection: compare the live database with the migration directory.
# Exits 1 and prints the SQL that would reconcile them when they differ.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
: "${ATLAS_DEV_URL:?set ATLAS_DEV_URL (an empty scratch Postgres database)}"
diff=$(atlas schema diff --dev-url "$ATLAS_DEV_URL" --from "$DATABASE_URL" --to file://migrations --exclude atlas_schema_revisions)
if [ -n "$diff" ] && ! grep -qi "schemas are synced" <<<"$diff"; then
  echo "DRIFT DETECTED: the live database differs from migrations/:" >&2
  echo "$diff" >&2
  exit 1
fi
echo "no drift: live database matches migrations/"
