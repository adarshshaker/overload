import { describe, expect, it } from 'vitest';

import { estimateOneRepMax, insertWorkoutSet } from '../../src/db/queries/workout-sets.js';
import { AppError } from '../../src/errors.js';
import {
  createExercise,
  createProgramWithDays,
  createUser,
  createWorkout,
  usePool,
} from './fixtures.js';

const pool = usePool();

interface PrRow {
  scope: 'overall' | 'program_day';
  program_day_id: string | null;
  weight_lbs: number;
  reps: number;
  estimated_1rm: number;
  workout_set_id: string | null;
}

async function prs(userId: string, exerciseId: string): Promise<PrRow[]> {
  const { rows } = await pool.query<PrRow>(
    `SELECT scope, program_day_id, weight_lbs, reps, estimated_1rm, workout_set_id
     FROM personal_records WHERE user_id = $1 AND exercise_id = $2
     ORDER BY scope, program_day_id`,
    [userId, exerciseId],
  );
  return rows;
}

/** A user with one exercise and a program with two days, plus a workout on each day. */
async function setup() {
  const userId = await createUser(pool);
  const exerciseId = await createExercise(pool, userId);
  const { programId, dayIds } = await createProgramWithDays(pool, userId, ['Heavy', 'Volume']);
  const [heavyDay = '', volumeDay = ''] = dayIds;
  const heavyWorkout = await createWorkout(pool, userId, { programId, programDayId: heavyDay });
  const volumeWorkout = await createWorkout(pool, userId, { programId, programDayId: volumeDay });
  return { userId, exerciseId, programId, heavyDay, volumeDay, heavyWorkout, volumeWorkout };
}

describe('estimateOneRepMax (Epley)', () => {
  it('uses weight x (1 + reps / 30), and the weight itself for a single', () => {
    expect(estimateOneRepMax(315, 1)).toBe(315);
    expect(estimateOneRepMax(200, 10)).toBe(266.67);
    expect(estimateOneRepMax(225, 5)).toBe(262.5);
  });
});

describe('insertWorkoutSet PR detection', () => {
  it('creates the overall and program-day PRs on the first set and flags it', async () => {
    const t = await setup();
    const set = await insertWorkoutSet(pool, t.userId, {
      workoutId: t.heavyWorkout,
      exerciseId: t.exerciseId,
      setNumber: 1,
      reps: 5,
      weightLbs: 225,
    });
    expect(set.isPr).toBe(true);
    expect(set.estimated1rm).toBe(262.5);
    expect(set.programDayId).toBe(t.heavyDay);
    expect(set.prScopes.sort()).toEqual(['overall', 'program_day']);

    const rows = await prs(t.userId, t.exerciseId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        weight_lbs: 225,
        reps: 5,
        estimated_1rm: 262.5,
        workout_set_id: set.id,
      });
    }
    const stored = await pool.query<{ is_pr: boolean }>(
      'SELECT is_pr FROM workout_sets WHERE id = $1',
      [set.id],
    );
    expect(stored.rows[0]?.is_pr).toBe(true);
  });

  it('never lets a lower (or equal) set overwrite a PR', async () => {
    const t = await setup();
    const base = { workoutId: t.heavyWorkout, exerciseId: t.exerciseId };
    const best = await insertWorkoutSet(pool, t.userId, {
      ...base,
      setNumber: 1,
      reps: 5,
      weightLbs: 225,
    });
    // Best: 225 x 5 = 262.5. Then 215 x 5 = 250.83 and a 236.25 single are lower, and
    // 225 x 5 again is equal, which is not a PR.
    const lower = await insertWorkoutSet(pool, t.userId, {
      ...base,
      setNumber: 2,
      reps: 5,
      weightLbs: 215,
    });
    const single = await insertWorkoutSet(pool, t.userId, {
      ...base,
      setNumber: 3,
      reps: 1,
      weightLbs: 236.25,
    });
    const equal = await insertWorkoutSet(pool, t.userId, {
      ...base,
      setNumber: 4,
      reps: 5,
      weightLbs: 225,
    });

    for (const set of [lower, single, equal]) {
      expect(set.isPr).toBe(false);
      expect(set.prScopes).toEqual([]);
    }
    const rows = await prs(t.userId, t.exerciseId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ estimated_1rm: 262.5, workout_set_id: best.id });
    }
  });

  it('updates both rows when a higher set arrives, and only the overall row from another day', async () => {
    const t = await setup();
    await insertWorkoutSet(pool, t.userId, {
      workoutId: t.heavyWorkout,
      exerciseId: t.exerciseId,
      setNumber: 1,
      reps: 5,
      weightLbs: 225,
    }); // 262.5 on Heavy

    // Volume day: 185 x 10 = 246.67. New program-day PR for Volume, but not overall.
    const volume = await insertWorkoutSet(pool, t.userId, {
      workoutId: t.volumeWorkout,
      exerciseId: t.exerciseId,
      setNumber: 1,
      reps: 10,
      weightLbs: 185,
    });
    expect(volume.prScopes).toEqual(['program_day']);
    expect(volume.isPr).toBe(true);

    // Volume day again: 205 x 10 = 273.33 beats everything. Both Volume and overall update.
    const big = await insertWorkoutSet(pool, t.userId, {
      workoutId: t.volumeWorkout,
      exerciseId: t.exerciseId,
      setNumber: 2,
      reps: 10,
      weightLbs: 205,
    });
    expect(big.prScopes.sort()).toEqual(['overall', 'program_day']);

    const rows = await prs(t.userId, t.exerciseId);
    const overall = rows.filter((r) => r.scope === 'overall');
    const heavy = rows.find((r) => r.program_day_id === t.heavyDay);
    const vol = rows.find((r) => r.program_day_id === t.volumeDay);
    expect(overall).toHaveLength(1);
    expect(overall[0]?.estimated_1rm).toBe(273.33);
    expect(heavy?.estimated_1rm).toBe(262.5);
    expect(vol?.estimated_1rm).toBe(273.33);
  });

  it('never duplicates the overall PR row, even under concurrent inserts', async () => {
    const t = await setup();
    const inserts = Array.from({ length: 20 }, (_, i) =>
      insertWorkoutSet(pool, t.userId, {
        workoutId: i % 2 === 0 ? t.heavyWorkout : t.volumeWorkout,
        exerciseId: t.exerciseId,
        setNumber: (i % 10) + 1,
        reps: 5,
        weightLbs: 200 + i * 5,
      }),
    );
    await Promise.all(inserts);

    const rows = await prs(t.userId, t.exerciseId);
    expect(rows.filter((r) => r.scope === 'overall')).toHaveLength(1);
    expect(rows.filter((r) => r.scope === 'program_day')).toHaveLength(2);
    // The overall PR is the best set of all: 295 x 5.
    expect(rows.find((r) => r.scope === 'overall')?.estimated_1rm).toBe(estimateOneRepMax(295, 5));
    const { rows: count } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM personal_records
       WHERE user_id = $1 AND exercise_id = $2 AND scope = 'overall'`,
      [t.userId, t.exerciseId],
    );
    expect(count[0]?.n).toBe(1);
  });

  it('writes only the overall PR for a workout with no program day', async () => {
    const userId = await createUser(pool);
    const exerciseId = await createExercise(pool, userId);
    const workoutId = await createWorkout(pool, userId);
    const set = await insertWorkoutSet(pool, userId, {
      workoutId,
      exerciseId,
      setNumber: 1,
      reps: 3,
      weightLbs: 275,
    });
    expect(set.prScopes).toEqual(['overall']);
    expect(await prs(userId, exerciseId)).toHaveLength(1);
  });

  it("refuses another user's workout or exercise, writing nothing", async () => {
    const alice = await setup();
    const bob = await setup();

    await expect(
      insertWorkoutSet(pool, bob.userId, {
        workoutId: alice.heavyWorkout,
        exerciseId: bob.exerciseId,
        setNumber: 1,
        reps: 5,
        weightLbs: 100,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'WORKOUT_NOT_FOUND' });

    await expect(
      insertWorkoutSet(pool, bob.userId, {
        workoutId: bob.heavyWorkout,
        exerciseId: alice.exerciseId,
        setNumber: 1,
        reps: 5,
        weightLbs: 100,
      }),
    ).rejects.toBeInstanceOf(AppError);

    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM workout_sets WHERE user_id = ANY($1)',
      [[alice.userId, bob.userId]],
    );
    expect(rows[0]?.n).toBe(0);
    expect(await prs(alice.userId, alice.exerciseId)).toEqual([]);
  });

  it('deleting a program day keeps its sets and the overall PR', async () => {
    const t = await setup();
    const set = await insertWorkoutSet(pool, t.userId, {
      workoutId: t.heavyWorkout,
      exerciseId: t.exerciseId,
      setNumber: 1,
      reps: 5,
      weightLbs: 225,
    });

    // Soft delete (what the app does): nothing else changes.
    await pool.query('UPDATE program_days SET deleted_at = now() WHERE id = $1', [t.heavyDay]);
    expect(await prs(t.userId, t.exerciseId)).toHaveLength(2);

    // Hard delete: sets and workouts keep their rows with program_day_id cleared, the overall
    // PR stays, and only the deleted day's program-day PR goes.
    await pool.query('DELETE FROM program_days WHERE id = $1 AND user_id = $2', [
      t.heavyDay,
      t.userId,
    ]);

    const sets = await pool.query<{ id: string; program_day_id: string | null; is_pr: boolean }>(
      'SELECT id, program_day_id, is_pr FROM workout_sets WHERE user_id = $1',
      [t.userId],
    );
    expect(sets.rows).toEqual([{ id: set.id, program_day_id: null, is_pr: true }]);

    const workout = await pool.query<{ program_day_id: string | null; user_id: string }>(
      'SELECT program_day_id, user_id FROM workouts WHERE id = $1',
      [t.heavyWorkout],
    );
    expect(workout.rows[0]).toEqual({ program_day_id: null, user_id: t.userId });

    const rows = await prs(t.userId, t.exerciseId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scope: 'overall',
      estimated_1rm: 262.5,
      workout_set_id: set.id,
    });
  });

  it('joins a transaction the caller already opened, and rolls back with it', async () => {
    const t = await setup();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await insertWorkoutSet({ client }, t.userId, {
        workoutId: t.heavyWorkout,
        exerciseId: t.exerciseId,
        setNumber: 1,
        reps: 5,
        weightLbs: 225,
      });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(await prs(t.userId, t.exerciseId)).toEqual([]);
  });
});
