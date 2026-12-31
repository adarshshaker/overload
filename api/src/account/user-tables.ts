/**
 * Every table that holds a user's rows (has a user_id column). Export reads all of them and
 * account deletion empties all of them, so a test checks this list against the live schema:
 * a new user-owned table fails that test until it is added here.
 *
 * The order is the deletion order, children before parents. Account deletion deletes table by
 * table instead of relying on the cascade from users, because three foreign keys into
 * exercises are ON DELETE RESTRICT (history must not lose its exercise), and a cascade that
 * reaches exercises before the sets that use it would fail.
 */
export interface UserTable {
  name: string;
  /** Keyset column for paging the export; null for small tables read in one go. */
  key: 'id' | null;
  /** Columns never exported: secrets, and internal sync bookkeeping. */
  omit: readonly string[];
}

const SYNC_INTERNAL = ['field_timestamps'] as const;

export const USER_TABLES: readonly UserTable[] = [
  { name: 'personal_records', key: 'id', omit: SYNC_INTERNAL },
  { name: 'progression_recommendations', key: 'id', omit: SYNC_INTERNAL },
  { name: 'workout_sets', key: 'id', omit: SYNC_INTERNAL },
  { name: 'workouts', key: 'id', omit: SYNC_INTERNAL },
  { name: 'program_day_exercises', key: 'id', omit: SYNC_INTERNAL },
  { name: 'coach_proposals', key: 'id', omit: SYNC_INTERNAL },
  { name: 'coach_tool_calls', key: 'id', omit: SYNC_INTERNAL },
  { name: 'coach_messages', key: 'id', omit: SYNC_INTERNAL },
  { name: 'coach_conversations', key: 'id', omit: SYNC_INTERNAL },
  { name: 'program_days', key: 'id', omit: SYNC_INTERNAL },
  { name: 'programs', key: 'id', omit: SYNC_INTERNAL },
  { name: 'exercises', key: 'id', omit: SYNC_INTERNAL },
  { name: 'user_equipment', key: 'id', omit: SYNC_INTERNAL },
  { name: 'body_weight_logs', key: 'id', omit: SYNC_INTERNAL },
  { name: 'food_logs', key: 'id', omit: SYNC_INTERNAL },
  { name: 'water_logs', key: 'id', omit: SYNC_INTERNAL },
  { name: 'sleep_logs', key: 'id', omit: SYNC_INTERNAL },
  { name: 'recovery_scores', key: 'id', omit: SYNC_INTERNAL },
  { name: 'user_profile', key: 'id', omit: SYNC_INTERNAL },
  { name: 'usage_counters', key: null, omit: [] },
  { name: 'nightly_job_runs', key: null, omit: [] },
  // Sessions: when and from which device. The token hash is a credential.
  { name: 'refresh_tokens', key: 'id', omit: ['token_hash'] },
];

/** Columns of users never exported. */
export const USERS_OMIT = ['password_hash'] as const;
