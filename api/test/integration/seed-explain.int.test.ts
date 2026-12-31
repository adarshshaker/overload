import { beforeAll, describe, expect, it } from 'vitest';

import { verifyPassword } from '../../src/auth/password.js';
import {
  STRENGTH_TREND_OVERALL_SQL,
  STRENGTH_TREND_PROGRAM_DAY_SQL,
  WEEKLY_DEFICIT_SQL,
  getWeeklyDeficit,
} from '../../src/db/queries/index.js';
import { DEMO_EMAIL, seedDemo, type SeedSummary } from '../../src/db/seed.js';
import { usePool } from './fixtures.js';

const pool = usePool();
const PASSWORD = 'test-only-demo-password';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

async function explain(sql: string, params: unknown[]): Promise<PlanNode[]> {
  const { rows } = await pool.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
    `EXPLAIN (FORMAT JSON) ${sql}`,
    params,
  );
  const plan = rows[0]?.['QUERY PLAN'][0].Plan;
  if (!plan) throw new Error('no plan');
  return flatten(plan);
}

const INDEX_NODES = ['Index Scan', 'Index Only Scan', 'Bitmap Index Scan'];

/**
 * Tables that grow with usage. These must never be sequentially scanned. users and user_profile
 * are excluded: at a few hundred rows they fit in a handful of pages, where a seq scan is the
 * planner's correct choice; with production-size tables their primary/unique keys take over.
 */
const HOT_TABLES = ['workout_sets', 'workouts', 'food_logs', 'exercises'];

function hotSeqScans(nodes: PlanNode[]): string[] {
  return nodes
    .filter((n) => n['Node Type'] === 'Seq Scan' && HOT_TABLES.includes(n['Relation Name'] ?? ''))
    .map((n) => n['Relation Name'] ?? '');
}

/** One line per plan node, for readable assertion messages. */
function describePlan(nodes: PlanNode[]): string {
  return nodes
    .map((n) => [n['Node Type'], n['Relation Name'], n['Index Name']].filter(Boolean).join(' '))
    .join(' | ');
}

describe('demo seed and query plans', () => {
  let summary: SeedSummary;
  let benchId = '';
  let heavyDayId = '';

  beforeAll(async () => {
    // Seed twice to prove re-running replaces rather than duplicates.
    await seedDemo(pool, { password: PASSWORD });
    summary = await seedDemo(pool, { password: PASSWORD, backgroundUsers: 200 });
    await pool.query('ANALYZE');
    const ids = await pool.query<{ bench: string; heavy: string }>(
      `SELECT (SELECT id FROM exercises WHERE user_id = $1 AND name = 'Bench Press') AS bench,
              (SELECT id FROM program_days WHERE user_id = $1 AND name = 'Upper A (Strength)') AS heavy`,
      [summary.userId],
    );
    benchId = ids.rows[0]?.bench ?? '';
    heavyDayId = ids.rows[0]?.heavy ?? '';
  }, 180_000);

  it('creates 12 weeks of realistic data for the demo user', async () => {
    expect(summary.weeks).toBe(12);
    expect(summary.workouts).toBeGreaterThan(40);
    expect(summary.sets).toBeGreaterThan(400);
    expect(summary.prSets).toBeGreaterThan(0);

    const { rows } = await pool.query<Record<string, number>>(
      `SELECT
         (SELECT count(*)::int FROM food_logs WHERE user_id = $1) AS food,
         (SELECT count(*)::int FROM water_logs WHERE user_id = $1) AS water,
         (SELECT count(*)::int FROM body_weight_logs WHERE user_id = $1) AS weights,
         (SELECT count(*)::int FROM sleep_logs WHERE user_id = $1) AS sleep,
         (SELECT count(*)::int FROM recovery_scores WHERE user_id = $1) AS recovery,
         (SELECT count(DISTINCT local_date)::int FROM food_logs WHERE user_id = $1) AS food_days,
         (SELECT count(*)::int FROM personal_records WHERE user_id = $1 AND scope = 'overall') AS overall_prs`,
      [summary.userId],
    );
    const counts = rows[0] ?? {};
    expect(counts.food_days).toBe(84);
    expect(counts.sleep).toBe(84);
    expect(counts.recovery).toBe(84);
    expect(counts.water).toBeGreaterThan(84 * 3);
    expect(counts.weights).toBeGreaterThan(60);
    // One overall PR per trained exercise (12 exercises in the program).
    expect(counts.overall_prs).toBe(12);

    const user = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      [DEMO_EMAIL],
    );
    expect(await verifyPassword(PASSWORD, user.rows[0]?.password_hash ?? '')).toBe(true);

    // A full week of the cut shows a deficit using adaptive maintenance.
    const week = await getWeeklyDeficit(pool, summary.userId, summary.lastDate);
    expect(week).toMatchObject({ daysElapsed: 7, maintenanceSource: 'adaptive' });
    expect(week?.deficit).toBeGreaterThan(0);
  });

  it('is idempotent: re-running replaces the demo user instead of duplicating it', async () => {
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM users WHERE email = $1',
      [DEMO_EMAIL],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('uses index scans on workout_sets for the strength trend (overall and per program day)', async () => {
    for (const [sql, params] of [
      [STRENGTH_TREND_OVERALL_SQL, [summary.userId, benchId, summary.firstDate, summary.lastDate]],
      [
        STRENGTH_TREND_PROGRAM_DAY_SQL,
        [summary.userId, benchId, summary.firstDate, summary.lastDate, heavyDayId],
      ],
    ] as const) {
      const nodes = await explain(sql, [...params]);
      expect(hotSeqScans(nodes), describePlan(nodes)).toEqual([]);
      // Any workout_sets index is fine: overall uses (user_id, exercise_id, program_day_id);
      // per program day the planner may prefer (program_day_id, user_id), which is narrower.
      const setsScan = nodes.find(
        (n) => INDEX_NODES.includes(n['Node Type']) && n['Index Name']?.startsWith('workout_sets_'),
      );
      expect(setsScan, describePlan(nodes)).toBeDefined();
    }
  });

  it('uses the food_logs (user_id, local_date) index for the weekly deficit', async () => {
    const nodes = await explain(WEEKLY_DEFICIT_SQL, [summary.userId, summary.lastDate]);
    expect(hotSeqScans(nodes), describePlan(nodes)).toEqual([]);
    const foodScan = nodes.find((n) => n['Index Name'] === 'food_logs_user_date_idx');
    expect(foodScan?.['Node Type'], describePlan(nodes)).toBeOneOf(INDEX_NODES);
  });
});
