import {
  type BodyWeightSummary,
  BodyWeightLogPageSchema,
  BodyWeightLogSchema,
  BodyWeightSummarySchema,
  CreateBodyWeightLogRequestSchema,
  CreateWaterLogRequestSchema,
  SummaryQuerySchema,
  UpdateBodyWeightLogRequestSchema,
  UpdateWaterLogRequestSchema,
  WaterLogPageSchema,
  WaterLogSchema,
  type WaterSummary,
  WaterSummarySchema,
} from '@overload/shared';
import type pg from 'pg';

import { type AnyRoute, defineRoute } from '../http/route.js';
import { crudRoutes } from './crud.js';

const DEFAULT_WATER_GOAL_OZ = 64;

// Weeks are ISO weeks (Monday start): date_trunc('week', date) is the Monday.
const BODY_WEIGHT_DAY_SQL = `
WITH logs AS (
  SELECT local_date, weight_lbs FROM body_weight_logs
  WHERE user_id = $1 AND deleted_at IS NULL AND local_date BETWEEN $2::date - 6 AND $3::date
)
SELECT l.local_date::text AS start, l.local_date::text AS "end", 1 AS count,
       l.weight_lbs AS average, l.weight_lbs AS min, l.weight_lbs AS max,
       (SELECT round(avg(w.weight_lbs), 2) FROM logs w
        WHERE w.local_date BETWEEN l.local_date - 6 AND l.local_date) AS trend
FROM logs l
WHERE l.local_date >= $2::date
ORDER BY l.local_date`;

const BODY_WEIGHT_WEEK_SQL = `
WITH weeks AS (
  SELECT date_trunc('week', local_date)::date AS week, count(*)::int AS count,
         round(avg(weight_lbs), 2) AS average, min(weight_lbs) AS min, max(weight_lbs) AS max
  FROM body_weight_logs
  WHERE user_id = $1 AND deleted_at IS NULL AND local_date BETWEEN $2::date AND $3::date
  GROUP BY 1
)
SELECT week::text AS start, (week + 6)::text AS "end", count, average, min, max,
       average - lag(average) OVER (ORDER BY week) AS trend
FROM weeks ORDER BY week`;

const WATER_SUMMARY_SQL = `
WITH goal AS (
  SELECT COALESCE((SELECT water_goal_oz FROM user_profile WHERE user_id = $1 AND deleted_at IS NULL), $5::int) AS oz
),
days AS (
  SELECT d::date AS day, COALESCE(sum(w.amount_oz), 0) AS total
  FROM generate_series($2::date, $3::date, interval '1 day') AS d
  LEFT JOIN water_logs w ON w.user_id = $1 AND w.deleted_at IS NULL AND w.local_date = d::date
  GROUP BY 1
),
buckets AS (
  SELECT CASE WHEN $4 = 'week' THEN date_trunc('week', day)::date ELSE day END AS start,
         count(*)::int AS days, sum(total) AS total,
         count(*) FILTER (WHERE total >= (SELECT oz FROM goal))::int AS goal_met
  FROM days GROUP BY 1
)
SELECT start::text AS start,
       (CASE WHEN $4 = 'week' THEN start + 6 ELSE start END)::text AS "end",
       days, total, round(total / days, 1) AS average, goal_met, (SELECT oz FROM goal) AS goal_oz
FROM buckets ORDER BY start`;

interface WeightRow {
  start: string;
  end: string;
  count: number;
  average: number;
  min: number;
  max: number;
  trend: number | null;
}

interface WaterRow {
  start: string;
  end: string;
  days: number;
  total: number;
  average: number;
  goal_met: number;
  goal_oz: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function createBodyRoutes(pool: pg.Pool): AnyRoute[] {
  const bodyWeightSummary = defineRoute({
    method: 'get',
    path: '/body-weight/summary',
    tag: 'Body weight',
    summary: 'Daily or weekly body-weight summary',
    description:
      'period=day: one bucket per weigh-in, with trendLbs the mean of the weigh-ins in the 7 days ending that day (it looks back before from). period=week: one bucket per Monday-start week with a weigh-in, with trendLbs the change in average from the previous such week. Range at most 366 days.',
    auth: true,
    query: SummaryQuerySchema,
    response: BodyWeightSummarySchema,
    handler: async ({ userId, query }): Promise<BodyWeightSummary> => {
      const sql = query.period === 'week' ? BODY_WEIGHT_WEEK_SQL : BODY_WEIGHT_DAY_SQL;
      const { rows } = await pool.query<WeightRow>(sql, [userId, query.from, query.to]);
      return {
        period: query.period,
        from: query.from,
        to: query.to,
        buckets: rows.map((r) => ({
          start: r.start,
          end: r.end,
          count: r.count,
          averageLbs: r.average,
          minLbs: r.min,
          maxLbs: r.max,
          trendLbs: r.trend === null ? null : round2(r.trend),
        })),
      };
    },
  });

  const waterSummary = defineRoute({
    method: 'get',
    path: '/water/summary',
    tag: 'Water',
    summary: 'Daily or weekly water summary',
    description:
      'Every day of the range is counted, including days with no water. period=week groups days into Monday-start weeks (days says how many of the week fall in the range). goalOz is the profile water goal (64 without a profile). Range at most 366 days.',
    auth: true,
    query: SummaryQuerySchema,
    response: WaterSummarySchema,
    handler: async ({ userId, query }): Promise<WaterSummary> => {
      const { rows } = await pool.query<WaterRow>(WATER_SUMMARY_SQL, [
        userId,
        query.from,
        query.to,
        query.period,
        DEFAULT_WATER_GOAL_OZ,
      ]);
      return {
        period: query.period,
        from: query.from,
        to: query.to,
        goalOz: rows[0]?.goal_oz ?? DEFAULT_WATER_GOAL_OZ,
        buckets: rows.map((r) => ({
          start: r.start,
          end: r.end,
          days: r.days,
          totalOz: r.total,
          averagePerDayOz: r.average,
          daysGoalMet: r.goal_met,
        })),
      };
    },
  });

  return [
    ...crudRoutes(pool, {
      table: 'body_weight_logs',
      path: '/body-weight',
      tag: 'Body weight',
      what: 'Body-weight log',
      create: CreateBodyWeightLogRequestSchema,
      update: UpdateBodyWeightLogRequestSchema,
      row: BodyWeightLogSchema,
      page: BodyWeightLogPageSchema,
      list: 'date',
      createDescription: 'One weigh-in per local date: a second one for the same date is a 409.',
      before: [bodyWeightSummary],
    }),
    ...crudRoutes(pool, {
      table: 'water_logs',
      path: '/water',
      tag: 'Water',
      what: 'Water log',
      create: CreateWaterLogRequestSchema,
      update: UpdateWaterLogRequestSchema,
      row: WaterLogSchema,
      page: WaterLogPageSchema,
      list: 'date',
      before: [waterSummary],
    }),
  ];
}
