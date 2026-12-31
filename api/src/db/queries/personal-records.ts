import type { Queryable } from '../../db.js';

/**
 * Live sets of the given exercises in training order. A set counts only when neither it nor its
 * workout is soft-deleted. Chronology: workout start, then set number, with ids as tiebreakers.
 */
const LIVE_SETS = `
SELECT s.id, s.exercise_id, s.program_day_id, s.weight_lbs, s.reps, s.estimated_1rm,
       s.created_at, w.started_at, w.id AS workout_id, s.set_number
FROM workout_sets s
JOIN workouts w ON w.id = s.workout_id AND w.user_id = s.user_id
WHERE s.user_id = $1 AND s.exercise_id = ANY($2::uuid[])
  AND s.deleted_at IS NULL AND w.deleted_at IS NULL
`;

const CHRONO = 'started_at, workout_id, set_number, id';

/**
 * is_pr: the set's estimated 1RM beat every earlier live set of the exercise, overall or on the
 * same program day. Only rows whose flag changes are written, so nothing else gets a new
 * sync_version.
 */
export const RECOMPUTE_PR_FLAGS_SQL = `
WITH live AS (${LIVE_SETS}),
ordered AS (
  SELECT id, program_day_id, estimated_1rm,
         max(estimated_1rm) OVER (PARTITION BY exercise_id ORDER BY ${CHRONO}
                                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_overall,
         max(estimated_1rm) OVER (PARTITION BY exercise_id, program_day_id ORDER BY ${CHRONO}
                                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_day
  FROM live
),
flags AS (
  SELECT id,
         (prev_overall IS NULL OR estimated_1rm > prev_overall
          OR (program_day_id IS NOT NULL AND (prev_day IS NULL OR estimated_1rm > prev_day))) AS is_pr
  FROM ordered
)
UPDATE workout_sets t SET is_pr = f.is_pr
FROM flags f
WHERE t.id = f.id AND t.user_id = $1 AND t.is_pr IS DISTINCT FROM f.is_pr
`;

/**
 * personal_records: the best live set per exercise (overall) and per exercise and program day.
 * Ties go to the earliest set. Rows are written only when their holder or values change; a PR
 * with no live sets left is soft-deleted so the deletion reaches devices through sync.
 */
export const RECOMPUTE_PR_ROWS_SQL = `
WITH live AS (${LIVE_SETS}),
best AS (
  (SELECT DISTINCT ON (exercise_id)
          'overall'::text AS scope, exercise_id, NULL::uuid AS program_day_id,
          id, weight_lbs, reps, estimated_1rm, created_at
   FROM live
   ORDER BY exercise_id, estimated_1rm DESC, ${CHRONO})
  UNION ALL
  (SELECT DISTINCT ON (exercise_id, program_day_id)
          'program_day'::text, exercise_id, program_day_id,
          id, weight_lbs, reps, estimated_1rm, created_at
   FROM live
   WHERE program_day_id IS NOT NULL
   ORDER BY exercise_id, program_day_id, estimated_1rm DESC, ${CHRONO})
),
upserted AS (
  INSERT INTO personal_records (user_id, exercise_id, scope, program_day_id, weight_lbs, reps,
                                estimated_1rm, workout_set_id, achieved_at)
  SELECT $1, exercise_id, scope, program_day_id, weight_lbs, reps, estimated_1rm, id, created_at
  FROM best
  ON CONFLICT ON CONSTRAINT personal_records_scope_key DO UPDATE
  SET weight_lbs = EXCLUDED.weight_lbs,
      reps = EXCLUDED.reps,
      estimated_1rm = EXCLUDED.estimated_1rm,
      workout_set_id = EXCLUDED.workout_set_id,
      achieved_at = EXCLUDED.achieved_at,
      deleted_at = NULL
  WHERE personal_records.workout_set_id IS DISTINCT FROM EXCLUDED.workout_set_id
     OR personal_records.estimated_1rm <> EXCLUDED.estimated_1rm
     OR personal_records.weight_lbs <> EXCLUDED.weight_lbs
     OR personal_records.reps <> EXCLUDED.reps
     OR personal_records.deleted_at IS NOT NULL
  RETURNING 1
)
UPDATE personal_records p SET deleted_at = now()
WHERE p.user_id = $1 AND p.exercise_id = ANY($2::uuid[]) AND p.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM best b
    WHERE b.exercise_id = p.exercise_id AND b.scope = p.scope
      AND b.program_day_id IS NOT DISTINCT FROM p.program_day_id)
`;

/**
 * Recomputes PR flags and personal records for the exercises from their remaining live sets.
 * Call inside the transaction that changed the sets.
 */
export async function recomputePersonalRecords(
  db: Queryable,
  userId: string,
  exerciseIds: Iterable<string>,
): Promise<void> {
  const ids = [...new Set(exerciseIds)];
  if (ids.length === 0) return;
  await db.query(RECOMPUTE_PR_FLAGS_SQL, [userId, ids]);
  await db.query(RECOMPUTE_PR_ROWS_SQL, [userId, ids]);
}
