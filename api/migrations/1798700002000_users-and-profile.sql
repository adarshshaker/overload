-- Up Migration

-- Accounts. Not synced to devices (no sync_version); soft-deleted via deleted_at.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  email citext NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$'),
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  time_zone text NOT NULL DEFAULT 'UTC' CHECK (is_valid_iana_time_zone(time_zone)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE TRIGGER users_touch_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Refresh tokens with rotation and reuse detection by family. Auth data is deliberately
-- excluded from sync: no sync_version or deleted_at (revoked_at is the "deleted" state).
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- SHA-256 of the token. The token itself is never stored.
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  family_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by uuid REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  device_label text CHECK (length(device_label) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX refresh_tokens_token_hash_key ON refresh_tokens (token_hash);
CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_replaced_by_idx ON refresh_tokens (replaced_by);

-- One profile per user. maintenance_calories is the Mifflin-St Jeor result times the activity
-- multiplier; adaptive_maintenance_calories is set later from weight and intake trends.
CREATE TABLE user_profile (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  birth_year smallint NOT NULL CHECK (birth_year BETWEEN 1900 AND 2100),
  sex text NOT NULL CHECK (sex IN ('male', 'female')),
  height_inches numeric(4, 1) NOT NULL CHECK (height_inches BETWEEN 36 AND 108),
  weight_lbs numeric(5, 1) NOT NULL CHECK (weight_lbs BETWEEN 50 AND 1000),
  activity_level text NOT NULL
    CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
  maintenance_calories integer NOT NULL CHECK (maintenance_calories BETWEEN 800 AND 10000),
  adaptive_maintenance_calories integer CHECK (adaptive_maintenance_calories BETWEEN 800 AND 10000),
  weight_unit text NOT NULL DEFAULT 'lbs' CHECK (weight_unit IN ('lbs', 'kg')),
  water_goal_oz integer NOT NULL DEFAULT 64 CHECK (water_goal_oz BETWEEN 1 AND 512),
  week_start text NOT NULL DEFAULT 'monday'
    CHECK (week_start IN ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')),
  health_data_ai_consent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL
);
SELECT attach_sync_columns('user_profile');

-- Loadable increments per equipment type, in lbs. Barbell: plate weights available in pairs
-- (e.g. [45, 25, 10, 5, 2.5]); dumbbell: each available dumbbell; machine/cable: the step.
-- Used to round recommended weights to something actually loadable.
CREATE TABLE user_equipment (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  equipment_type text NOT NULL
    CHECK (equipment_type IN ('barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'other')),
  increments_lbs jsonb NOT NULL CHECK (is_positive_lbs_array(increments_lbs)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL
);
CREATE UNIQUE INDEX user_equipment_user_type_key ON user_equipment (user_id, equipment_type)
  WHERE deleted_at IS NULL;
SELECT attach_sync_columns('user_equipment');

-- Down Migration

DROP TABLE user_equipment;
DROP TABLE user_profile;
DROP TABLE refresh_tokens;
DROP TABLE users;
