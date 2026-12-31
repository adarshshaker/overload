import {
  CreateFoodLogRequestSchema,
  DAILY_ENTRY_LIMIT,
  type FoodLog,
  FoodLogPageSchema,
  FoodLogSchema,
  type NutritionDaily,
  NutritionDailyQuerySchema,
  NutritionDailySchema,
  UpdateFoodLogRequestSchema,
  WeeklyDeficitQuerySchema,
  WeeklyDeficitSchema,
} from '@overload/shared';
import type pg from 'pg';

import { getWeeklyDeficit } from '../db/queries/weekly-deficit.js';
import { AppError, notFound } from '../errors.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { mapRows } from '../sync/store.js';
import { type DbRow, selectList } from '../sync/tables.js';
import { crudRoutes } from './crud.js';
import { localToday } from './date-list.js';

const DAILY_TOTALS_SQL = `
SELECT count(*)::int AS entry_count,
       COALESCE(sum(calories), 0)::int AS calories,
       COALESCE(sum(protein_g), 0) AS protein_g,
       COALESCE(sum(carbs_g), 0) AS carbs_g,
       COALESCE(sum(fat_g), 0) AS fat_g,
       (SELECT COALESCE(adaptive_maintenance_calories, maintenance_calories)
        FROM user_profile WHERE user_id = $1 AND deleted_at IS NULL) AS maintenance
FROM food_logs
WHERE user_id = $1 AND local_date = $2 AND deleted_at IS NULL`;

const DAILY_ENTRIES_SQL = `
SELECT ${selectList('food_logs')} FROM food_logs
WHERE user_id = $1 AND local_date = $2 AND deleted_at IS NULL
ORDER BY created_at, id
LIMIT $3`;

/** The Monday of weekOf's week, and the last day to count: its Sunday, or today if sooner. */
const WEEK_BOUNDS_SQL = `
SELECT monday::text AS monday, today::text AS today, LEAST(monday + 6, today)::text AS as_of
FROM (SELECT $2::date - (extract(isodow FROM $2::date)::int - 1) AS monday,
             (now() AT TIME ZONE u.time_zone)::date AS today
      FROM users u WHERE u.id = $1) s`;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function createNutritionRoutes(pool: pg.Pool): AnyRoute[] {
  return [
    ...crudRoutes(pool, {
      table: 'food_logs',
      path: '/food-logs',
      tag: 'Food logs',
      what: 'Food log',
      create: CreateFoodLogRequestSchema,
      update: UpdateFoodLogRequestSchema,
      row: FoodLogSchema,
      page: FoodLogPageSchema,
      list: 'date',
      createDescription:
        'For manual entries and for saving a barcode or label-scan result (source barcode needs barcode). AI estimates are created by POST /food/estimate.',
    }),
    defineRoute({
      method: 'get',
      path: '/nutrition/daily',
      tag: 'Nutrition',
      summary: 'Totals and entries for one local date',
      auth: true,
      query: NutritionDailyQuerySchema,
      response: NutritionDailySchema,
      handler: async ({ userId, query }): Promise<NutritionDaily> => {
        const [totals, entries] = await Promise.all([
          pool.query<{
            entry_count: number;
            calories: number;
            protein_g: number;
            carbs_g: number;
            fat_g: number;
            maintenance: number | null;
          }>(DAILY_TOTALS_SQL, [userId, query.date]),
          pool.query<DbRow>(DAILY_ENTRIES_SQL, [userId, query.date, DAILY_ENTRY_LIMIT]),
        ]);
        const t = totals.rows[0];
        return {
          date: query.date,
          totals: {
            calories: t?.calories ?? 0,
            proteinG: round1(t?.protein_g ?? 0),
            carbsG: round1(t?.carbs_g ?? 0),
            fatG: round1(t?.fat_g ?? 0),
          },
          maintenanceCalories: t?.maintenance ?? null,
          entryCount: t?.entry_count ?? 0,
          entries: mapRows<FoodLog>('food_logs', entries.rows),
        };
      },
    }),
    defineRoute({
      method: 'get',
      path: '/nutrition/weekly-deficit',
      tag: 'Nutrition',
      summary: 'Rolling calorie deficit for a Monday-start week',
      description:
        'From Monday through Sunday, or through today for the current week: intake against maintenance (adaptive when known, else the formula) times the days elapsed. weekOf is any date in the week and defaults to today. 404 without a profile; 400 for a week that has not started.',
      auth: true,
      query: WeeklyDeficitQuerySchema,
      response: WeeklyDeficitSchema,
      errors: [404],
      handler: async ({ userId, query }) => {
        const weekOf = query.weekOf ?? (await localToday(pool, userId));
        const { rows } = await pool.query<{ monday: string; today: string; as_of: string }>(
          WEEK_BOUNDS_SQL,
          [userId, weekOf],
        );
        const bounds = rows[0];
        if (!bounds) throw new Error('authenticated user has no users row');
        if (bounds.monday > bounds.today) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
            { path: 'query.weekOf', message: 'That week has not started yet' },
          ]);
        }
        const deficit = await getWeeklyDeficit(pool, userId, bounds.as_of);
        if (!deficit) throw notFound('Profile');
        return deficit;
      },
    }),
  ];
}
