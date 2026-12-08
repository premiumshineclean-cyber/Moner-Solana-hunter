-- Desired state of the PostgreSQL schema (Atlas source of truth).
-- Change this file, then generate a versioned migration:
--   atlas migrate diff <name> --env local
-- Never edit an applied migration in migrations/; add a new one.
-- Times are UNIX epoch seconds (double precision) to match the app and the SQLite schema.

CREATE TABLE "filter_profiles" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "params" jsonb NOT NULL DEFAULT '{}',
  "is_default" boolean NOT NULL DEFAULT false,
  "created" double precision NOT NULL,
  "updated" double precision NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "filter_profiles_name_key" UNIQUE ("name")
);
-- At most one default profile.
CREATE UNIQUE INDEX "filter_profiles_one_default" ON "filter_profiles" ("is_default") WHERE "is_default";

CREATE TABLE "hunts" (
  "id" text NOT NULL,
  "started" double precision NOT NULL,
  "finished" double precision NULL,
  "status" text NOT NULL,
  "trigger" text NOT NULL,
  "profile_id" text NULL,
  "params" jsonb NOT NULL DEFAULT '{}',
  "stats" jsonb NOT NULL DEFAULT '{}',
  "error" text NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "hunts_status_check" CHECK ("status" IN ('running', 'done', 'error')),
  CONSTRAINT "hunts_profile_fk" FOREIGN KEY ("profile_id") REFERENCES "filter_profiles" ("id") ON DELETE SET NULL
);
CREATE INDEX "hunts_status_finished_idx" ON "hunts" ("status", "finished" DESC);
CREATE INDEX "hunts_started_idx" ON "hunts" ("started" DESC);

CREATE TABLE "results" (
  "hunt_id" text NOT NULL,
  "mint" text NOT NULL,
  "rank" integer NOT NULL,
  "score" real NOT NULL,
  "verdict" text NOT NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("hunt_id", "mint"),
  CONSTRAINT "results_hunt_fk" FOREIGN KEY ("hunt_id") REFERENCES "hunts" ("id") ON DELETE CASCADE,
  CONSTRAINT "results_verdict_check" CHECK ("verdict" IN ('PASSED', 'CAUTION', 'INCOMPLETE', 'AVOID'))
);
CREATE INDEX "results_hunt_rank_idx" ON "results" ("hunt_id", "rank");

CREATE TABLE "tokens" (
  "mint" text NOT NULL,
  "symbol" text NULL,
  "first_seen" double precision NOT NULL,
  "updated" double precision NOT NULL,
  "score" real NULL,
  "verdict" text NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("mint")
);
CREATE INDEX "tokens_updated_idx" ON "tokens" ("updated" DESC);

CREATE TABLE "wallets" (
  "address" text NOT NULL,
  "label" text NOT NULL DEFAULT '',
  "kind" text NOT NULL,
  "source" text NOT NULL DEFAULT '',
  "added" double precision NOT NULL,
  "last_checked" double precision NULL,
  "last_signature" text NULL,
  "stats" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("address"),
  CONSTRAINT "wallets_kind_check" CHECK ("kind" IN ('whale', 'discovered'))
);
CREATE INDEX "wallets_kind_idx" ON "wallets" ("kind");

CREATE TABLE "wallet_events" (
  "signature" text NOT NULL,
  "wallet" text NOT NULL,
  "time" double precision NOT NULL,
  "action" text NOT NULL,
  "mint" text NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("signature", "wallet"),
  CONSTRAINT "wallet_events_action_check" CHECK ("action" IN ('buy', 'sell'))
);
CREATE INDEX "wallet_events_time_idx" ON "wallet_events" ("time" DESC);
CREATE INDEX "wallet_events_mint_idx" ON "wallet_events" ("mint", "action", "time" DESC);
CREATE INDEX "wallet_events_wallet_idx" ON "wallet_events" ("wallet", "time" DESC);

CREATE TABLE "devs" (
  "address" text NOT NULL,
  "best_mcap" double precision NOT NULL DEFAULT 0,
  "best_mint" text NULL,
  "best_symbol" text NULL,
  "launches" integer NOT NULL DEFAULT 0,
  "successes" integer NOT NULL DEFAULT 0,
  "migrations" integer NOT NULL DEFAULT 0,
  "rugs" integer NOT NULL DEFAULT 0,
  "updated" double precision NOT NULL,
  "data" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("address")
);
CREATE INDEX "devs_rank_idx" ON "devs" ("successes", "best_mcap" DESC);

CREATE TABLE "news" (
  "id" text NOT NULL,
  "published" double precision NOT NULL,
  "source" text NOT NULL,
  "kind" text NOT NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("id")
);
CREATE INDEX "news_published_idx" ON "news" ("published" DESC);

CREATE TABLE "alerts" (
  "mint" text NOT NULL,
  "time" double precision NOT NULL,
  "score" real NOT NULL,
  PRIMARY KEY ("mint")
);

CREATE TABLE "notifications" (
  "id" text NOT NULL,
  "time" double precision NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "data" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("id")
);
CREATE INDEX "notifications_time_idx" ON "notifications" ("time" DESC);

CREATE TABLE "kv" (
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  PRIMARY KEY ("key")
);
