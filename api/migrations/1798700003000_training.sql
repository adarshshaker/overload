-- Up Migration

-- Ownership: every child table repeats user_id and references its parent through a composite
-- foreign key (parent_id, user_id) -> parent (id, user_id). A row can therefore never point at
-- another user's exercise, program, workout or set. Parents expose UNIQUE (id, user_id) for this.
-- ON DELETE SET NULL (col) nulls only the parent id, never user_id.

CREATE TABLE exercises (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  equipment_type text NOT NULL
    CHECK (equipment_type IN ('barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'other')),
  movement_pattern text NOT NULL CHECK (movement_pattern IN ('bilateral', 'unilateral')),
  muscle_group text NOT NULL CHECK (muscle_group IN (
    'chest', 'back', 'shoulders', 'biceps', 'triceps', 'forearms', 'quads', 'hamstrings',
    'glutes', 'calves', 'core', 'full_body', 'other')),
  notes text CHECK (length(notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX exercises_user_name_key ON exercises (user_id, lower(name))
  WHERE deleted_at IS NULL;
SELECT attach_sync_columns('exercises');

CREATE TABLE programs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  description text CHECK (length(description) <= 2000),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id)
);
-- At most one active (non-deleted) program per user.
CREATE UNIQUE INDEX programs_one_active_per_user ON programs (user_id)
  WHERE is_active AND deleted_at IS NULL;
SELECT attach_sync_columns('programs');

CREATE TABLE program_days (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  program_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  day_order smallint NOT NULL CHECK (day_order BETWEEN 1 AND 31),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id),
  FOREIGN KEY (program_id, user_id) REFERENCES programs (id, user_id) ON DELETE CASCADE
);
CREATE INDEX program_days_program_idx ON program_days (program_id, user_id);
SELECT attach_sync_columns('program_days');

-- What the progression engine reads: the prescription for each exercise on a program day.
CREATE TABLE program_day_exercises (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  program_day_id uuid NOT NULL,
  exercise_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 50),
  target_sets smallint NOT NULL CHECK (target_sets BETWEEN 1 AND 20),
  rep_range_min smallint NOT NULL CHECK (rep_range_min BETWEEN 1 AND 100),
  rep_range_max smallint NOT NULL CHECK (rep_range_max BETWEEN 1 AND 100),
  target_rpe numeric(3, 1) CHECK (target_rpe BETWEEN 5 AND 10 AND target_rpe * 2 = trunc(target_rpe * 2)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CHECK (rep_range_min <= rep_range_max),
  FOREIGN KEY (program_day_id, user_id) REFERENCES program_days (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id, user_id) REFERENCES exercises (id, user_id) ON DELETE RESTRICT
);
CREATE INDEX program_day_exercises_day_idx ON program_day_exercises (program_day_id, user_id);
CREATE INDEX program_day_exercises_exercise_idx ON program_day_exercises (exercise_id, user_id);
SELECT attach_sync_columns('program_day_exercises');

-- A training session. Program and day names are snapshotted so history survives renames
-- and deletions; the ids are set to NULL when the program or day is deleted.
CREATE TABLE workouts (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  program_id uuid,
  program_day_id uuid,
  program_name text CHECK (length(program_name) <= 100),
  program_day_name text CHECK (length(program_day_name) <= 100),
  local_date date NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  duration_minutes integer CHECK (duration_minutes BETWEEN 0 AND 1440),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  FOREIGN KEY (program_id, user_id) REFERENCES programs (id, user_id) ON DELETE SET NULL (program_id),
  FOREIGN KEY (program_day_id, user_id) REFERENCES program_days (id, user_id)
    ON DELETE SET NULL (program_day_id)
);
CREATE INDEX workouts_user_date_idx ON workouts (user_id, local_date);
CREATE INDEX workouts_program_idx ON workouts (program_id, user_id);
CREATE INDEX workouts_program_day_idx ON workouts (program_day_id, user_id);
SELECT attach_sync_columns('workouts');

-- estimated_1rm is Epley (weight x (1 + reps / 30)), or the weight itself for a single.
-- It is a stored generated column, so it is computed on insert and can never drift on update.
-- program_day_id is denormalized from the workout for per-day trends and PRs.
CREATE TABLE workout_sets (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workout_id uuid NOT NULL,
  exercise_id uuid NOT NULL,
  program_day_id uuid,
  set_number smallint NOT NULL CHECK (set_number BETWEEN 1 AND 100),
  reps smallint NOT NULL CHECK (reps BETWEEN 1 AND 100),
  weight_lbs numeric(6, 2) NOT NULL CHECK (weight_lbs BETWEEN 0 AND 2000),
  rpe numeric(3, 1) CHECK (rpe BETWEEN 1 AND 10 AND rpe * 2 = trunc(rpe * 2)),
  estimated_1rm numeric(7, 2) NOT NULL GENERATED ALWAYS AS (
    CASE WHEN reps = 1 THEN weight_lbs ELSE round(weight_lbs * (1 + reps / 30.0), 2) END
  ) STORED,
  is_pr boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id),
  FOREIGN KEY (workout_id, user_id) REFERENCES workouts (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (exercise_id, user_id) REFERENCES exercises (id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (program_day_id, user_id) REFERENCES program_days (id, user_id)
    ON DELETE SET NULL (program_day_id)
);
-- Strength trends and PR lookups. Also covers the (exercise_id, user_id) foreign key:
-- both columns are leading equality keys.
CREATE INDEX workout_sets_user_exercise_day_idx
  ON workout_sets (user_id, exercise_id, program_day_id);
CREATE INDEX workout_sets_workout_idx ON workout_sets (workout_id);
CREATE INDEX workout_sets_program_day_idx ON workout_sets (program_day_id, user_id);
SELECT attach_sync_columns('workout_sets');

-- Best estimated 1RM per exercise, overall and per program day. program_day_id is NULL exactly
-- when scope = 'overall', and NULLS NOT DISTINCT makes the overall row unique too.
-- Deleting a program day deletes only its program_day-scoped PRs; the overall PR stays.
CREATE TABLE personal_records (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  exercise_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('overall', 'program_day')),
  program_day_id uuid,
  weight_lbs numeric(6, 2) NOT NULL CHECK (weight_lbs BETWEEN 0 AND 2000),
  reps smallint NOT NULL CHECK (reps BETWEEN 1 AND 100),
  estimated_1rm numeric(7, 2) NOT NULL CHECK (estimated_1rm >= 0),
  workout_set_id uuid,
  achieved_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CONSTRAINT personal_records_scope_day_check CHECK ((scope = 'overall') = (program_day_id IS NULL)),
  CONSTRAINT personal_records_scope_key
    UNIQUE NULLS NOT DISTINCT (user_id, exercise_id, scope, program_day_id),
  FOREIGN KEY (exercise_id, user_id) REFERENCES exercises (id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (program_day_id, user_id) REFERENCES program_days (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (workout_set_id, user_id) REFERENCES workout_sets (id, user_id)
    ON DELETE SET NULL (workout_set_id)
);
-- The (exercise_id, user_id) foreign key is covered by personal_records_scope_key.
CREATE INDEX personal_records_program_day_idx ON personal_records (program_day_id, user_id);
CREATE INDEX personal_records_workout_set_idx ON personal_records (workout_set_id, user_id);
SELECT attach_sync_columns('personal_records');

-- Down Migration

DROP TABLE personal_records;
DROP TABLE workout_sets;
DROP TABLE workouts;
DROP TABLE program_day_exercises;
DROP TABLE program_days;
DROP TABLE programs;
DROP TABLE exercises;
