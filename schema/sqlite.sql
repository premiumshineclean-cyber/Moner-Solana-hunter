-- SQLite mirror of schema/schema.sql for local runs and tests (no DATABASE_URL).
-- Keep it in step with schema/schema.sql; tests/test_store.py compares the two.
CREATE TABLE IF NOT EXISTS filter_profiles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, params TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL, updated REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS filter_profiles_one_default ON filter_profiles (is_default) WHERE is_default;
CREATE TABLE IF NOT EXISTS hunts (
  id TEXT PRIMARY KEY, started REAL NOT NULL, finished REAL, status TEXT NOT NULL
    CHECK (status IN ('running', 'done', 'error')),
  trigger TEXT NOT NULL, profile_id TEXT REFERENCES filter_profiles (id) ON DELETE SET NULL,
  params TEXT NOT NULL DEFAULT '{}', stats TEXT NOT NULL DEFAULT '{}', error TEXT
);
CREATE INDEX IF NOT EXISTS hunts_status_finished_idx ON hunts (status, finished DESC);
CREATE INDEX IF NOT EXISTS hunts_started_idx ON hunts (started DESC);
CREATE TABLE IF NOT EXISTS results (
  hunt_id TEXT NOT NULL REFERENCES hunts (id) ON DELETE CASCADE, mint TEXT NOT NULL, rank INTEGER NOT NULL,
  score REAL NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('PASSED', 'CAUTION', 'INCOMPLETE', 'AVOID')),
  data TEXT NOT NULL, PRIMARY KEY (hunt_id, mint)
);
CREATE INDEX IF NOT EXISTS results_hunt_rank_idx ON results (hunt_id, rank);
CREATE TABLE IF NOT EXISTS tokens (
  mint TEXT PRIMARY KEY, symbol TEXT, first_seen REAL NOT NULL, updated REAL NOT NULL, score REAL, verdict TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_updated_idx ON tokens (updated DESC);
CREATE TABLE IF NOT EXISTS wallets (
  address TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL CHECK (kind IN ('whale', 'discovered')),
  source TEXT NOT NULL DEFAULT '', added REAL NOT NULL, last_checked REAL, last_signature TEXT,
  stats TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS wallets_kind_idx ON wallets (kind);
CREATE TABLE IF NOT EXISTS wallet_events (
  signature TEXT NOT NULL, wallet TEXT NOT NULL, time REAL NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('buy', 'sell')), mint TEXT, data TEXT NOT NULL,
  PRIMARY KEY (signature, wallet)
);
CREATE INDEX IF NOT EXISTS wallet_events_time_idx ON wallet_events (time DESC);
CREATE INDEX IF NOT EXISTS wallet_events_mint_idx ON wallet_events (mint, action, time DESC);
CREATE INDEX IF NOT EXISTS wallet_events_wallet_idx ON wallet_events (wallet, time DESC);
CREATE TABLE IF NOT EXISTS devs (
  address TEXT PRIMARY KEY, best_mcap REAL NOT NULL DEFAULT 0, best_mint TEXT, best_symbol TEXT,
  launches INTEGER NOT NULL DEFAULT 0, successes INTEGER NOT NULL DEFAULT 0, migrations INTEGER NOT NULL DEFAULT 0,
  rugs INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL, data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS devs_rank_idx ON devs (successes, best_mcap DESC);
CREATE TABLE IF NOT EXISTS news (
  id TEXT PRIMARY KEY, published REAL NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS news_published_idx ON news (published DESC);
CREATE TABLE IF NOT EXISTS alerts (mint TEXT PRIMARY KEY, time REAL NOT NULL, score REAL NOT NULL);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, time REAL NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS notifications_time_idx ON notifications (time DESC);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
