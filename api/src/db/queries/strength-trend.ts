import type { Queryable } from '../../db.js';

/**
 * Best set (highest estimated 1RM) per training day for one exercise, either across all
 * training (overall) or only on one program day. Two statements rather than one with
 * `$3 IS NULL OR ...`, so each gets a plan that uses workout_sets_user_exercise_day_idx.
 */
const SELECT_BEST_SET_PER_DAY = `
SELECT DISTINCT ON (w.local_date)
       w.local_date::text AS local_date,
       s.id AS set_id,
       s.estimated_1rm,
       s.weight_lbs,
       s.reps
FROM workout_sets s
JOIN workouts w ON w.id = s.workout_id AND w.user_id = s.user_id
`;

const FILTERS = `
  AND s.deleted_at IS NULL
  AND w.deleted_at IS NULL
  AND w.local_date BETWEEN $3 AND $4
ORDER BY w.local_date, s.estimated_1rm DESC, s.weight_lbs DESC
`;

export const STRENGTH_TREND_OVERALL_SQL = `${SELECT_BEST_SET_PER_DAY}
WHERE s.user_id = $1 AND s.exercise_id = $2
${FILTERS}`;

export const STRENGTH_TREND_PROGRAM_DAY_SQL = `${SELECT_BEST_SET_PER_DAY}
WHERE s.user_id = $1 AND s.exercise_id = $2 AND s.program_day_id = $5
${FILTERS}`;

interface Row {
  local_date: string;
  set_id: string;
  estimated_1rm: number;
  weight_lbs: number;
  reps: number;
}

export interface StrengthTrendPoint {
  localDate: string;
  setId: string;
  estimated1rm: number;
  weightLbs: number;
  reps: number;
}

export interface StrengthTrendQuery {
  exerciseId: string;
  /** Omit for the overall trend. */
  programDayId?: string;
  from: string;
  to: string;
}

export async function getStrengthTrend(
  db: Queryable,
  userId: string,
  { exerciseId, programDayId, from, to }: StrengthTrendQuery,
): Promise<StrengthTrendPoint[]> {
  const { rows } =
    programDayId === undefined
      ? await db.query<Row>(STRENGTH_TREND_OVERALL_SQL, [userId, exerciseId, from, to])
      : await db.query<Row>(STRENGTH_TREND_PROGRAM_DAY_SQL, [
          userId,
          exerciseId,
          from,
          to,
          programDayId,
        ]);
  return rows.map((row) => ({
    localDate: row.local_date,
    setId: row.set_id,
    estimated1rm: row.estimated_1rm,
    weightLbs: row.weight_lbs,
    reps: row.reps,
  }));
}
