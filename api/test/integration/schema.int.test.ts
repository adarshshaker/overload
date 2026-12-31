import { describe, expect, it } from 'vitest';

import {
  createExercise,
  createProgramWithDays,
  createUser,
  createWorkout,
  usePool,
} from './fixtures.js';

const pool = usePool();

describe('schema behaviour', () => {
  it('generates time-ordered UUIDv7 ids', async () => {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT uuid_generate_v7()::text AS id FROM generate_series(1, 50)',
    );
    const ids = rows.map((r) => r.id);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(new Set(ids).size).toBe(50);
    // The 48-bit millisecond timestamp prefix never goes backwards. (Ids from the same
    // millisecond differ only in random bits, so full-string order isn't guaranteed.)
    const prefixes = ids.map((id) => id.slice(0, 13));
    expect([...prefixes].sort()).toEqual(prefixes);
  });

  it('stamps sync_version from one global sequence on insert and update', async () => {
    const userId = await createUser(pool);
    const a = await createExercise(pool, userId, 'Squat');
    const b = await createExercise(pool, userId, 'Deadlift');
    const versions = async () =>
      (
        await pool.query<{ id: string; sync_version: number; created_at: Date; updated_at: Date }>(
          'SELECT id, sync_version, created_at, updated_at FROM exercises WHERE id = ANY($1)',
          [[a, b]],
        )
      ).rows;

    const before = await versions();
    const va = before.find((r) => r.id === a);
    const vb = before.find((r) => r.id === b);
    expect(vb?.sync_version).toBeGreaterThan(va?.sync_version ?? Infinity);

    await pool.query(
      `UPDATE exercises SET notes = 'cue: brace', created_at = '2000-01-01' WHERE id = $1`,
      [a],
    );
    const after = (await versions()).find((r) => r.id === a);
    expect(after?.sync_version).toBeGreaterThan(vb?.sync_version ?? Infinity);
    expect(after?.updated_at.getTime()).toBeGreaterThanOrEqual(va?.updated_at.getTime() ?? 0);
    // created_at cannot be rewritten by an update.
    expect(after?.created_at.toISOString()).toBe(va?.created_at.toISOString());
  });

  it('accepts IANA time zones and rejects abbreviations and junk', async () => {
    await expect(createUser(pool, { timeZone: 'America/New_York' })).resolves.toBeTruthy();
    await expect(createUser(pool, { timeZone: 'UTC' })).resolves.toBeTruthy();
    for (const bad of ['EST', 'Mars/Olympus_Mons', '+05:00', 'posix/America/New_York']) {
      await expect(createUser(pool, { timeZone: bad }), bad).rejects.toThrow(/check constraint/);
    }
  });

  it('allows only one active program per user', async () => {
    const userId = await createUser(pool);
    const insert = () =>
      pool.query(`INSERT INTO programs (user_id, name, is_active) VALUES ($1, 'P', true)`, [
        userId,
      ]);
    await insert();
    await expect(insert()).rejects.toThrow(/programs_one_active_per_user/);
    // A soft-deleted active program doesn't count.
    await pool.query('UPDATE programs SET deleted_at = now() WHERE user_id = $1', [userId]);
    await expect(insert()).resolves.toBeTruthy();
  });

  it('keeps exercise names unique per user, case-insensitively, among live rows', async () => {
    const userId = await createUser(pool);
    const other = await createUser(pool);
    const id = await createExercise(pool, userId, 'Bench Press');
    await expect(createExercise(pool, userId, 'bench press')).rejects.toThrow(
      /exercises_user_name_key/,
    );
    await expect(createExercise(pool, other, 'Bench Press')).resolves.toBeTruthy();
    await pool.query('UPDATE exercises SET deleted_at = now() WHERE id = $1', [id]);
    await expect(createExercise(pool, userId, 'BENCH PRESS')).resolves.toBeTruthy();
  });

  it('checks per-user uniqueness at commit: swaps pass, real duplicates fail', async () => {
    const userId = await createUser(pool);
    const a = await createExercise(pool, userId, 'Bench Press');
    const b = await createExercise(pool, userId, 'Squat');
    // One statement trading the two names: a row-by-row unique index would reject it.
    await pool.query(
      `UPDATE exercises SET name = CASE id WHEN $1::uuid THEN 'Squat' ELSE 'Bench Press' END
       WHERE id = ANY($2::uuid[])`,
      [a, [a, b]],
    );
    const { rows } = await pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM exercises WHERE user_id = $1 ORDER BY name',
      [userId],
    );
    expect(rows).toEqual([
      { id: b, name: 'Bench Press' },
      { id: a, name: 'Squat' },
    ]);

    // A transient duplicate inside a transaction is fine if it's gone by commit...
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs) VALUES ($1, '2026-12-01', 180)`,
        [userId],
      );
      await client.query(
        `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs) VALUES ($1, '2026-12-01', 181)`,
        [userId],
      );
      await client.query(
        `UPDATE body_weight_logs SET local_date = '2026-12-02' WHERE user_id = $1 AND weight_lbs = 181`,
        [userId],
      );
      await client.query('COMMIT');

      // ...but a duplicate still there at commit is rejected.
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs) VALUES ($1, '2026-12-01', 182)`,
        [userId],
      );
      await expect(client.query('COMMIT')).rejects.toThrow(/body_weight_logs_user_date_key/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it("rejects a row that points at another user's parent row", async () => {
    const alice = await createUser(pool);
    const bob = await createUser(pool);
    const aliceExercise = await createExercise(pool, alice);
    const bobWorkout = await createWorkout(pool, bob);
    await expect(
      pool.query(
        `INSERT INTO workout_sets (user_id, workout_id, exercise_id, set_number, reps, weight_lbs)
         VALUES ($1, $2, $3, 1, 5, 100)`,
        [bob, bobWorkout, aliceExercise],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('computes estimated_1rm with Epley, and the weight itself for a single', async () => {
    const userId = await createUser(pool);
    const exerciseId = await createExercise(pool, userId);
    const workoutId = await createWorkout(pool, userId);
    const { rows } = await pool.query<{ reps: number; estimated_1rm: number }>(
      `INSERT INTO workout_sets (user_id, workout_id, exercise_id, set_number, reps, weight_lbs)
       VALUES ($1, $2, $3, 1, 1, 315), ($1, $2, $3, 2, 10, 200), ($1, $2, $3, 3, 5, 0)
       RETURNING reps, estimated_1rm`,
      [userId, workoutId, exerciseId],
    );
    expect(rows.map((r) => r.estimated_1rm)).toEqual([315, 266.67, 0]);
  });

  it('enforces numeric ranges and enum values with CHECK constraints', async () => {
    const userId = await createUser(pool);
    const exerciseId = await createExercise(pool, userId);
    const workoutId = await createWorkout(pool, userId);
    const set = (reps: number, weight: number, rpe: number | null) =>
      pool.query(
        `INSERT INTO workout_sets (user_id, workout_id, exercise_id, set_number, reps, weight_lbs, rpe)
         VALUES ($1, $2, $3, 1, $4, $5, $6)`,
        [userId, workoutId, exerciseId, reps, weight, rpe],
      );
    await expect(set(0, 100, null)).rejects.toThrow(/check constraint/);
    await expect(set(101, 100, null)).rejects.toThrow(/check constraint/);
    await expect(set(5, 2000.5, null)).rejects.toThrow(/check constraint/);
    await expect(set(5, 100, 8.3)).rejects.toThrow(/check constraint/);
    await expect(set(5, 100, 8.5)).resolves.toBeTruthy();
    await expect(
      pool.query(
        `INSERT INTO food_logs (user_id, local_date, meal_name, calories, source)
         VALUES ($1, '2026-12-01', 'Lunch', 500, 'telepathy')`,
        [userId],
      ),
    ).rejects.toThrow(/check constraint/);
    await expect(
      pool.query(
        `INSERT INTO water_logs (user_id, local_date, amount_oz) VALUES ($1, '2026-12-01', 0)`,
        [userId],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it('requires program_day_id to be NULL exactly when the PR scope is overall', async () => {
    const userId = await createUser(pool);
    const exerciseId = await createExercise(pool, userId);
    const { dayIds } = await createProgramWithDays(pool, userId, ['Day 1']);
    const pr = (scope: string, dayId: string | null) =>
      pool.query(
        `INSERT INTO personal_records (user_id, exercise_id, scope, program_day_id, weight_lbs, reps,
           estimated_1rm, achieved_at)
         VALUES ($1, $2, $3, $4, 100, 5, 116.67, now())`,
        [userId, exerciseId, scope, dayId],
      );
    await expect(pr('overall', dayIds[0] ?? null)).rejects.toThrow(
      /personal_records_scope_day_check/,
    );
    await expect(pr('program_day', null)).rejects.toThrow(/personal_records_scope_day_check/);
    await expect(pr('overall', null)).resolves.toBeTruthy();
    // NULLS NOT DISTINCT: a second overall row for the same exercise is a duplicate.
    await expect(pr('overall', null)).rejects.toThrow(/personal_records_scope_key/);
  });

  it('validates equipment increments as a non-empty array of positive numbers', async () => {
    const userId = await createUser(pool);
    const insert = (type: string, increments: unknown) =>
      pool.query(
        'INSERT INTO user_equipment (user_id, equipment_type, increments_lbs) VALUES ($1, $2, $3)',
        [userId, type, JSON.stringify(increments)],
      );
    await expect(insert('barbell', [45, 25, 10, 5, 2.5])).resolves.toBeTruthy();
    await expect(insert('dumbbell', [])).rejects.toThrow(/check constraint/);
    await expect(insert('dumbbell', [5, -5])).rejects.toThrow(/check constraint/);
    await expect(insert('dumbbell', ['5'])).rejects.toThrow(/check constraint/);
    await expect(insert('dumbbell', { a: 5 })).rejects.toThrow(/check constraint/);
  });
});
