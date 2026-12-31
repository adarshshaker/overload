import type { Queryable } from '../../db.js';

/**
 * Training volume (sum of reps x weight, as logged) per exercise per ISO week (Monday start),
 * for workouts with local_date in [from, to].
 */
export const WEEKLY_VOLUME_SQL = `
SELECT (w.local_date - (extract(isodow FROM w.local_date)::int - 1))::text AS week_start,
       s.exercise_id,
       e.name AS exercise_name,
       count(*)::int AS sets,
       sum(s.reps)::int AS reps,
       sum(s.reps * s.weight_lbs) AS volume_lbs
FROM workouts w
JOIN workout_sets s ON s.workout_id = w.id AND s.user_id = w.user_id
JOIN exercises e ON e.id = s.exercise_id AND e.user_id = s.user_id
WHERE w.user_id = $1
  AND w.local_date BETWEEN $2 AND $3
  AND w.deleted_at IS NULL
  AND s.deleted_at IS NULL
GROUP BY 1, s.exercise_id, e.name
ORDER BY 1, e.name
`;

interface Row {
  week_start: string;
  exercise_id: string;
  exercise_name: string;
  sets: number;
  reps: number;
  volume_lbs: number;
}

export interface WeeklyVolume {
  weekStart: string;
  exerciseId: string;
  exerciseName: string;
  sets: number;
  reps: number;
  volumeLbs: number;
}

export async function getWeeklyVolume(
  db: Queryable,
  userId: string,
  range: { from: string; to: string },
): Promise<WeeklyVolume[]> {
  const { rows } = await db.query<Row>(WEEKLY_VOLUME_SQL, [userId, range.from, range.to]);
  return rows.map((row) => ({
    weekStart: row.week_start,
    exerciseId: row.exercise_id,
    exerciseName: row.exercise_name,
    sets: row.sets,
    reps: row.reps,
    volumeLbs: row.volume_lbs,
  }));
}
