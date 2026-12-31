import type { Queryable } from '../../db.js';

/**
 * Rolling calorie deficit for the ISO week (Monday = day 1) containing `asOf`.
 *
 * Each day from Monday through asOf: intake so far vs. maintenance x days elapsed, using
 * adaptive maintenance when present. Positive deficit = ate less than maintenance.
 * asOf defaults to "today" in the user's time zone. The week always starts on Monday
 * (ISO 8601) regardless of the profile's week_start, which is a display preference.
 */
export const WEEKLY_DEFICIT_SQL = `
WITH params AS (
  SELECT u.id AS user_id,
         COALESCE($2::date, (now() AT TIME ZONE u.time_zone)::date) AS as_of,
         COALESCE(p.adaptive_maintenance_calories, p.maintenance_calories) AS maintenance,
         p.adaptive_maintenance_calories IS NOT NULL AS is_adaptive
  FROM users u
  JOIN user_profile p ON p.user_id = u.id AND p.deleted_at IS NULL
  WHERE u.id = $1 AND u.deleted_at IS NULL
),
week AS (
  SELECT params.*, as_of - (extract(isodow FROM as_of)::int - 1) AS week_start
  FROM params
),
intake AS (
  SELECT f.local_date, sum(f.calories)::int AS calories
  FROM week w
  JOIN food_logs f
    ON f.user_id = w.user_id
   AND f.local_date BETWEEN w.week_start AND w.as_of
   AND f.deleted_at IS NULL
  GROUP BY f.local_date
)
SELECT d.day::date::text AS local_date,
       (d.day::date - w.week_start + 1) AS day_number,
       w.week_start::text AS week_start,
       w.as_of::text AS as_of,
       w.maintenance,
       w.is_adaptive,
       COALESCE(i.calories, 0) AS intake,
       sum(COALESCE(i.calories, 0)) OVER (ORDER BY d.day) AS cumulative_intake,
       w.maintenance * (d.day::date - w.week_start + 1) AS cumulative_maintenance
FROM week w
CROSS JOIN generate_series(w.week_start::timestamp, w.as_of::timestamp, interval '1 day') AS d (day)
LEFT JOIN intake i ON i.local_date = d.day::date
ORDER BY d.day
`;

interface Row {
  local_date: string;
  day_number: number;
  week_start: string;
  as_of: string;
  maintenance: number;
  is_adaptive: boolean;
  intake: number;
  cumulative_intake: number;
  cumulative_maintenance: number;
}

export interface DeficitDay {
  localDate: string;
  /** 1 = Monday ... 7 = Sunday. */
  dayNumber: number;
  intake: number;
  cumulativeIntake: number;
  cumulativeMaintenance: number;
  /** cumulativeMaintenance - cumulativeIntake. Positive = deficit, negative = surplus. */
  cumulativeDeficit: number;
}

export interface WeeklyDeficit {
  weekStart: string;
  asOf: string;
  daysElapsed: number;
  maintenancePerDay: number;
  maintenanceSource: 'adaptive' | 'formula';
  intake: number;
  deficit: number;
  days: DeficitDay[];
}

/** Returns null when the user has no profile (so no maintenance to compare against). */
export async function getWeeklyDeficit(
  db: Queryable,
  userId: string,
  asOf?: string,
): Promise<WeeklyDeficit | null> {
  const { rows } = await db.query<Row>(WEEKLY_DEFICIT_SQL, [userId, asOf ?? null]);
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return null;

  const days = rows.map((row) => ({
    localDate: row.local_date,
    dayNumber: row.day_number,
    intake: row.intake,
    cumulativeIntake: row.cumulative_intake,
    cumulativeMaintenance: row.cumulative_maintenance,
    cumulativeDeficit: row.cumulative_maintenance - row.cumulative_intake,
  }));

  return {
    weekStart: first.week_start,
    asOf: first.as_of,
    daysElapsed: last.day_number,
    maintenancePerDay: first.maintenance,
    maintenanceSource: first.is_adaptive ? 'adaptive' : 'formula',
    intake: last.cumulative_intake,
    deficit: last.cumulative_maintenance - last.cumulative_intake,
    days,
  };
}
