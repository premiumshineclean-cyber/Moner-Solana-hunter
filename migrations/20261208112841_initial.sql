-- Create "alerts" table
CREATE TABLE "public"."alerts" (
  "mint" text NOT NULL,
  "time" double precision NOT NULL,
  "score" real NOT NULL,
  PRIMARY KEY ("mint")
);
-- Create "devs" table
CREATE TABLE "public"."devs" (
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
-- Create index "devs_rank_idx" to table: "devs"
CREATE INDEX "devs_rank_idx" ON "public"."devs" ("successes", "best_mcap" DESC);
-- Create "filter_profiles" table
CREATE TABLE "public"."filter_profiles" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "params" jsonb NOT NULL DEFAULT '{}',
  "is_default" boolean NOT NULL DEFAULT false,
  "created" double precision NOT NULL,
  "updated" double precision NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "filter_profiles_name_key" UNIQUE ("name")
);
-- Create index "filter_profiles_one_default" to table: "filter_profiles"
CREATE UNIQUE INDEX "filter_profiles_one_default" ON "public"."filter_profiles" ("is_default") WHERE is_default;
-- Create "kv" table
CREATE TABLE "public"."kv" (
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  PRIMARY KEY ("key")
);
-- Create "news" table
CREATE TABLE "public"."news" (
  "id" text NOT NULL,
  "published" double precision NOT NULL,
  "source" text NOT NULL,
  "kind" text NOT NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("id")
);
-- Create index "news_published_idx" to table: "news"
CREATE INDEX "news_published_idx" ON "public"."news" ("published" DESC);
-- Create "notifications" table
CREATE TABLE "public"."notifications" (
  "id" text NOT NULL,
  "time" double precision NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "data" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("id")
);
-- Create index "notifications_time_idx" to table: "notifications"
CREATE INDEX "notifications_time_idx" ON "public"."notifications" ("time" DESC);
-- Create "tokens" table
CREATE TABLE "public"."tokens" (
  "mint" text NOT NULL,
  "symbol" text NULL,
  "first_seen" double precision NOT NULL,
  "updated" double precision NOT NULL,
  "score" real NULL,
  "verdict" text NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("mint")
);
-- Create index "tokens_updated_idx" to table: "tokens"
CREATE INDEX "tokens_updated_idx" ON "public"."tokens" ("updated" DESC);
-- Create "wallet_events" table
CREATE TABLE "public"."wallet_events" (
  "signature" text NOT NULL,
  "wallet" text NOT NULL,
  "time" double precision NOT NULL,
  "action" text NOT NULL,
  "mint" text NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("signature", "wallet"),
  CONSTRAINT "wallet_events_action_check" CHECK (action = ANY (ARRAY['buy'::text, 'sell'::text]))
);
-- Create index "wallet_events_mint_idx" to table: "wallet_events"
CREATE INDEX "wallet_events_mint_idx" ON "public"."wallet_events" ("mint", "action", "time" DESC);
-- Create index "wallet_events_time_idx" to table: "wallet_events"
CREATE INDEX "wallet_events_time_idx" ON "public"."wallet_events" ("time" DESC);
-- Create index "wallet_events_wallet_idx" to table: "wallet_events"
CREATE INDEX "wallet_events_wallet_idx" ON "public"."wallet_events" ("wallet", "time" DESC);
-- Create "wallets" table
CREATE TABLE "public"."wallets" (
  "address" text NOT NULL,
  "label" text NOT NULL DEFAULT '',
  "kind" text NOT NULL,
  "source" text NOT NULL DEFAULT '',
  "added" double precision NOT NULL,
  "last_checked" double precision NULL,
  "last_signature" text NULL,
  "stats" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("address"),
  CONSTRAINT "wallets_kind_check" CHECK (kind = ANY (ARRAY['whale'::text, 'discovered'::text]))
);
-- Create index "wallets_kind_idx" to table: "wallets"
CREATE INDEX "wallets_kind_idx" ON "public"."wallets" ("kind");
-- Create "hunts" table
CREATE TABLE "public"."hunts" (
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
  CONSTRAINT "hunts_profile_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."filter_profiles" ("id") ON UPDATE NO ACTION ON DELETE SET NULL,
  CONSTRAINT "hunts_status_check" CHECK (status = ANY (ARRAY['running'::text, 'done'::text, 'error'::text]))
);
-- Create index "hunts_started_idx" to table: "hunts"
CREATE INDEX "hunts_started_idx" ON "public"."hunts" ("started" DESC);
-- Create index "hunts_status_finished_idx" to table: "hunts"
CREATE INDEX "hunts_status_finished_idx" ON "public"."hunts" ("status", "finished" DESC);
-- Create "results" table
CREATE TABLE "public"."results" (
  "hunt_id" text NOT NULL,
  "mint" text NOT NULL,
  "rank" integer NOT NULL,
  "score" real NOT NULL,
  "verdict" text NOT NULL,
  "data" jsonb NOT NULL,
  PRIMARY KEY ("hunt_id", "mint"),
  CONSTRAINT "results_hunt_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "results_verdict_check" CHECK (verdict = ANY (ARRAY['PASSED'::text, 'CAUTION'::text, 'INCOMPLETE'::text, 'AVOID'::text]))
);
-- Create index "results_hunt_rank_idx" to table: "results"
CREATE INDEX "results_hunt_rank_idx" ON "public"."results" ("hunt_id", "rank");
