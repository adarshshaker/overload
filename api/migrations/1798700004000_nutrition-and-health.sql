-- Up Migration

CREATE TABLE food_logs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  meal_name text NOT NULL CHECK (length(btrim(meal_name)) BETWEEN 1 AND 50),
  calories integer NOT NULL CHECK (calories BETWEEN 0 AND 10000),
  protein_g numeric(6, 1) NOT NULL DEFAULT 0 CHECK (protein_g BETWEEN 0 AND 1000),
  carbs_g numeric(6, 1) NOT NULL DEFAULT 0 CHECK (carbs_g BETWEEN 0 AND 1000),
  fat_g numeric(6, 1) NOT NULL DEFAULT 0 CHECK (fat_g BETWEEN 0 AND 1000),
  source text NOT NULL
    CHECK (source IN ('manual', 'label_photo', 'ai_estimate', 'barcode', 'food_photo')),
  barcode text CHECK (barcode ~ '^[0-9]{8,14}$'),
  serving_description text CHECK (length(serving_description) <= 200),
  -- Model output: untrusted text, rendered as plain text only.
  ai_notes text CHECK (length(ai_notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CHECK (source <> 'barcode' OR barcode IS NOT NULL)
);
CREATE INDEX food_logs_user_date_idx ON food_logs (user_id, local_date);
SELECT attach_sync_columns('food_logs');

CREATE TABLE water_logs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  amount_oz numeric(6, 1) NOT NULL CHECK (amount_oz > 0 AND amount_oz <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL
);
CREATE INDEX water_logs_user_date_idx ON water_logs (user_id, local_date);
SELECT attach_sync_columns('water_logs');

CREATE TABLE body_weight_logs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  weight_lbs numeric(5, 1) NOT NULL CHECK (weight_lbs BETWEEN 50 AND 1000),
  notes text CHECK (length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL
);
-- One live weigh-in per day; also serves (user_id, local_date) lookups.
CREATE UNIQUE INDEX body_weight_logs_user_date_key ON body_weight_logs (user_id, local_date)
  WHERE deleted_at IS NULL;
SELECT attach_sync_columns('body_weight_logs');

-- local_date is the morning the night ended.
CREATE TABLE sleep_logs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  sleep_start timestamptz NOT NULL,
  sleep_end timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 0 AND 1440),
  deep_minutes integer CHECK (deep_minutes BETWEEN 0 AND 1440),
  rem_minutes integer CHECK (rem_minutes BETWEEN 0 AND 1440),
  light_minutes integer CHECK (light_minutes BETWEEN 0 AND 1440),
  awake_minutes integer CHECK (awake_minutes BETWEEN 0 AND 1440),
  resting_hr smallint CHECK (resting_hr BETWEEN 20 AND 250),
  hrv_ms numeric(5, 1) CHECK (hrv_ms > 0 AND hrv_ms <= 500),
  source text NOT NULL CHECK (source IN ('healthkit', 'health_connect', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CHECK (sleep_end > sleep_start),
  CONSTRAINT sleep_logs_user_date_source_key UNIQUE (user_id, local_date, source)
);
SELECT attach_sync_columns('sleep_logs');

-- inputs holds the values the score was computed from, so every score is explainable.
CREATE TABLE recovery_scores (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  local_date date NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  inputs jsonb NOT NULL CHECK (jsonb_typeof(inputs) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CONSTRAINT recovery_scores_user_date_key UNIQUE (user_id, local_date)
);
SELECT attach_sync_columns('recovery_scores');

-- Down Migration

DROP TABLE recovery_scores;
DROP TABLE sleep_logs;
DROP TABLE body_weight_logs;
DROP TABLE water_logs;
DROP TABLE food_logs;
