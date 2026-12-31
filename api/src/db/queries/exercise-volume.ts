import type { Queryable } from '../../db.js';

/** Volume (reps x weight) of one exercise per ISO week (Monday start), local_date in [from, to]. */
export const EXERCISE_WEEKLY_VOLUME_SQL = `
SELECT (w.local_date - (extract(isodow FROM w.local_date)::int - 1))::text AS week_start,
       count(*)::int AS sets,
       sum(s.reps)::int AS reps,
       sum(s.reps * s.weight_lbs) AS volume_lbs
FROM workout_sets s
JOIN workouts w ON w.id = s.workout_id AND w.user_id = s.user_id
WHERE s.user_id = $1
  AND s.exercise_id = $2
  AND w.local_date BETWEEN $3 AND $4
  AND s.deleted_at IS NULL
  AND w.deleted_at IS NULL
GROUP BY 1
ORDER BY 1
`;

export interface ExerciseWeek {
  weekStart: string;
  sets: number;
  reps: number;
  volumeLbs: number;
}

export async function getExerciseWeeklyVolume(
  db: Queryable,
  userId: string,
  exerciseId: string,
  range: { from: string; to: string },
): Promise<ExerciseWeek[]> {
  const { rows } = await db.query<{
    week_start: string;
    sets: number;
    reps: number;
    volume_lbs: number;
  }>(EXERCISE_WEEKLY_VOLUME_SQL, [userId, exerciseId, range.from, range.to]);
  return rows.map((row) => ({
    weekStart: row.week_start,
    sets: row.sets,
    reps: row.reps,
    volumeLbs: row.volume_lbs,
  }));
}
