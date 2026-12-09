# AGENTS.md — working on Moner Solana Hunter

Instructions for coding agents (and people) changing this repository.

## What this is
A Solana meme-coin hunter: FastAPI app (`hunter/app.py`) serving a dashboard (`web/`), a hunt
pipeline (`hunter/engine/hunter.py`), whale and developer tracking, news collection, and a Discord bot.
Every number shown to a user carries its source; a missing source yields `null` + verdict
`INCOMPLETE`, never a guess. Safety rules live in `hunter/engine/safety.py` and come from the
meme-coin-hunter skill: any FAIL means `AVOID`.

## Commands
| Task | Command |
|---|---|
| Install | `pip install -r requirements-dev.txt` |
| Tests (SQLite only) | `pytest -q` |
| Tests incl. PostgreSQL | `TEST_DATABASE_URL=postgresql://user@host/db pytest -q` (the DB's public schema is dropped and rebuilt) |
| Lint | `ruff check hunter tests` |
| Run locally | `uvicorn hunter.app:app --reload` (SQLite at `./data/hunter.db`) |

## Database: Atlas schema-as-code
- **Source of truth:** `schema/schema.sql` (PostgreSQL desired state). Never edit an applied file in
  `migrations/`; add a new one.
- To change the schema:
  1. Edit `schema/schema.sql`, and mirror it in `schema/sqlite.sql` (`tests/test_store.py` fails if they differ).
  2. `ATLAS_DEV_URL=postgres://…/empty_db?sslmode=disable atlas migrate diff <name> --env local`
  3. `atlas migrate lint --env local --latest 1` — destructive or data-dependent changes are errors.
  4. Update `hunter/store.py` and add a store test (it runs on both backends).
- Production applies migrations in Railway's pre-deploy step (`scripts/migrate.sh`). The app never
  creates PostgreSQL tables itself; on startup it refuses to run if tables are missing.
- Drift: `scripts/drift-check.sh` (needs `DATABASE_URL` and `ATLAS_DEV_URL`) exits 1 on any difference.
- CI (`.github/workflows/ci.yml`) validates `atlas.sum`, lints the newest migration, and fails if
  `schema.sql` has changes no migration covers.

## Store rules (`hunter/store.py`)
- One SQL text for both backends: `?` is a parameter, `?j` a JSON parameter; `GREATEST` exists on both.
- Multi-statement writes go through `_tx` (one transaction).
- Developer counters only grow (`GREATEST`); a manual whale is never demoted by discovery.

## Conventions
- Network calls go through `hunter.net.net` (rate limit per host, retries, TTL cache). Raise
  `SourceError`; it redacts credentials. Never log a URL that may carry a key without `redact()`.
- Provider parsers return `None` for absent numbers (`net.num`), never `0`.
- Tests are offline: `tests/test_engine.py::offline` patches `net` in every source module with an
  `httpx.MockTransport`. A new source module must be added to that list.
- Write endpoints require `X-Access-Key` when `APP_ACCESS_KEY` is set and are rate-limited per IP.
- The Discord bot uses its own application token. Never reuse another bot's token: syncing slash
  commands would replace that bot's commands.

## Do not
- Do not weaken a safety rule or a test to make a hunt pass.
- Do not add a dependency without pinning it in `requirements.txt`.
- Do not commit `.env` or any key.


## Moner Trade Bot (`trader/`, port 8081)
- Separate FastAPI app (`trader.app:app`) sharing `hunter.net` and `hunter.obs`; same image, chosen by `APP_MODULE`.
- Its own SQLite file (`TRADER_DB_PATH`) for the live track record; it never touches the hunter's Atlas schema.
- Honesty rules: a win rate shown to the user is always out-of-sample (walk-forward, purge gap,
  threshold chosen on validation, test measured once). Never report training accuracy, never show
  a signal on stale data, OTC assets or around high-impact news. Do not loosen these to get more signals.
- Model changes follow `ml_pipeline/PIPELINE.md` (the ml-pipeline plugin's gates).
- Tests: `tests/test_trader.py` (offline; its `client` fixture patches `net` in every trader module
  that imports it: add a new source module there).
