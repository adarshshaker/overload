-- Up Migration

-- Open Food Facts lookups, shared by every user (a barcode is not personal data, and no user id
-- is stored). found = false caches a "not found" so unknown codes don't hit the upstream API on
-- every scan. product holds the normalized, length-capped result, never the raw upstream JSON.
CREATE TABLE food_barcode_cache (
  barcode text PRIMARY KEY CHECK (barcode ~ '^[0-9]{8,14}$'),
  found boolean NOT NULL,
  product jsonb CHECK (product IS NULL OR jsonb_typeof(product) = 'object'),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CHECK (found = (product IS NOT NULL))
);

-- Per-user daily counters for quotas that must survive a restart (AI requests, data exports).
-- local_date is the user's local date, so a quota resets at the user's midnight. Server-side
-- only: not synced. The primary key also serves user_id lookups and the cascade.
CREATE TABLE usage_counters (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  counter text NOT NULL CHECK (counter IN ('ai_request', 'data_export')),
  local_date date NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, counter, local_date)
);

-- One row per user per local night once the nightly job has run, so a retried or duplicated
-- job is a no-op. Server-side only: not synced.
CREATE TABLE nightly_job_runs (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, local_date)
);

-- The nightly dispatcher selects users by time zone every 15 minutes.
CREATE INDEX users_time_zone_idx ON users (time_zone) WHERE deleted_at IS NULL;

-- Date-range lists page by (local_date DESC, id DESC), like workouts.
CREATE INDEX food_logs_user_date_id_idx ON food_logs (user_id, local_date DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX water_logs_user_date_id_idx ON water_logs (user_id, local_date DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX body_weight_logs_user_date_id_idx
  ON body_weight_logs (user_id, local_date DESC, id DESC) WHERE deleted_at IS NULL;
-- GET /equipment lists live rows in id order.
CREATE INDEX user_equipment_user_live_idx ON user_equipment (user_id, id) WHERE deleted_at IS NULL;

-- Down Migration

DROP INDEX user_equipment_user_live_idx;
DROP INDEX body_weight_logs_user_date_id_idx;
DROP INDEX water_logs_user_date_id_idx;
DROP INDEX food_logs_user_date_id_idx;
DROP INDEX users_time_zone_idx;
DROP TABLE nightly_job_runs;
DROP TABLE usage_counters;
DROP TABLE food_barcode_cache;
