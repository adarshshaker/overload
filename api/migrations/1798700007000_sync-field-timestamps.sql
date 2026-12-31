-- Up Migration

-- Per-field last-write-wins for offline sync. For each column a client (or the REST API) has
-- written, field_timestamps holds {"<column>": {"c": <client ms>, "r": <server receive ms>}}.
-- A change to a field applies when its (c, r) pair is greater than the stored pair.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'user_profile', 'user_equipment', 'exercises', 'programs', 'program_days',
    'program_day_exercises', 'workouts', 'workout_sets', 'personal_records', 'food_logs',
    'water_logs', 'body_weight_logs', 'sleep_logs', 'recovery_scores',
    'progression_recommendations', 'coach_conversations', 'coach_messages', 'coach_tool_calls',
    'coach_proposals'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN field_timestamps jsonb NOT NULL DEFAULT ''{}''::jsonb '
      'CHECK (jsonb_typeof(field_timestamps) = ''object'')', tbl);
  END LOOP;
END
$$;

-- Cursor-paginated list endpoints: live rows of one user in id (creation) order.
CREATE INDEX exercises_user_live_idx ON exercises (user_id, id) WHERE deleted_at IS NULL;
CREATE INDEX programs_user_live_idx ON programs (user_id, id) WHERE deleted_at IS NULL;
CREATE INDEX personal_records_user_live_idx ON personal_records (user_id, id)
  WHERE deleted_at IS NULL;
-- GET /workouts?from=&to= pages by (local_date DESC, id DESC).
CREATE INDEX workouts_user_date_id_idx ON workouts (user_id, local_date DESC, id DESC)
  WHERE deleted_at IS NULL;

-- Down Migration

DROP INDEX workouts_user_date_id_idx;
DROP INDEX personal_records_user_live_idx;
DROP INDEX programs_user_live_idx;
DROP INDEX exercises_user_live_idx;
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'user_profile', 'user_equipment', 'exercises', 'programs', 'program_days',
    'program_day_exercises', 'workouts', 'workout_sets', 'personal_records', 'food_logs',
    'water_logs', 'body_weight_logs', 'sleep_logs', 'recovery_scores',
    'progression_recommendations', 'coach_conversations', 'coach_messages', 'coach_tool_calls',
    'coach_proposals'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP COLUMN field_timestamps', tbl);
  END LOOP;
END
$$;
