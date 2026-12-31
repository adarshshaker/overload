import { describe, expect, it } from 'vitest';

import { getStrengthTrend, getWeeklyDeficit, getWeeklyVolume } from '../../src/db/queries/index.js';
import { insertWorkoutSet } from '../../src/db/queries/workout-sets.js';
import {
  addFood,
  createExercise,
  createProgramWithDays,
  createUser,
  createWorkout,
  usePool,
} from './fixtures.js';

const pool = usePool();

// December 2026: Monday the 14th through Sunday the 20th.
const MON = '2026-12-14';
const WED = '2026-12-16';
const SUN = '2026-12-20';

describe('getWeeklyDeficit', () => {
  it('treats Monday as day 1 of the ISO week', async () => {
    const userId = await createUser(pool, { maintenance: 2500 });

    const monday = await getWeeklyDeficit(pool, userId, MON);
    expect(monday).toMatchObject({ weekStart: MON, asOf: MON, daysElapsed: 1 });
    expect(monday?.days.map((d) => d.dayNumber)).toEqual([1]);

    const sunday = await getWeeklyDeficit(pool, userId, SUN);
    expect(sunday).toMatchObject({ weekStart: MON, asOf: SUN, daysElapsed: 7 });
    expect(sunday?.days.map((d) => d.localDate)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);

    // The Monday after belongs to the next week.
    const nextMonday = await getWeeklyDeficit(pool, userId, '2026-12-21');
    expect(nextMonday).toMatchObject({ weekStart: '2026-12-21', daysElapsed: 1 });
  });

  it('compares cumulative intake with maintenance x days elapsed', async () => {
    const userId = await createUser(pool, { maintenance: 2500 });
    await addFood(pool, userId, MON, 1200);
    await addFood(pool, userId, MON, 800); // Monday 2000
    // Tuesday: nothing logged, still counts as a day of maintenance.
    await addFood(pool, userId, WED, 3000);
    await addFood(pool, userId, '2026-12-13', 9999); // previous Sunday: other week
    await addFood(pool, userId, '2026-12-17', 9999); // Thursday: after asOf

    const result = await getWeeklyDeficit(pool, userId, WED);
    expect(result).toMatchObject({
      weekStart: MON,
      daysElapsed: 3,
      maintenancePerDay: 2500,
      maintenanceSource: 'formula',
      intake: 5000,
      deficit: 2500, // 7500 - 5000
    });
    expect(result?.days).toEqual([
      {
        localDate: MON,
        dayNumber: 1,
        intake: 2000,
        cumulativeIntake: 2000,
        cumulativeMaintenance: 2500,
        cumulativeDeficit: 500,
      },
      {
        localDate: '2026-12-15',
        dayNumber: 2,
        intake: 0,
        cumulativeIntake: 2000,
        cumulativeMaintenance: 5000,
        cumulativeDeficit: 3000,
      },
      {
        localDate: WED,
        dayNumber: 3,
        intake: 3000,
        cumulativeIntake: 5000,
        cumulativeMaintenance: 7500,
        cumulativeDeficit: 2500,
      },
    ]);
  });

  it('uses adaptive maintenance when present', async () => {
    const userId = await createUser(pool, { maintenance: 2500, adaptiveMaintenance: 2300 });
    await addFood(pool, userId, MON, 2000);
    const result = await getWeeklyDeficit(pool, userId, MON);
    expect(result).toMatchObject({
      maintenancePerDay: 2300,
      maintenanceSource: 'adaptive',
      deficit: 300,
    });
  });

  it('ignores soft-deleted food logs', async () => {
    const userId = await createUser(pool, { maintenance: 2000 });
    await addFood(pool, userId, MON, 500);
    await addFood(pool, userId, MON, 700);
    await pool.query(
      'UPDATE food_logs SET deleted_at = now() WHERE user_id = $1 AND calories = 700',
      [userId],
    );
    expect((await getWeeklyDeficit(pool, userId, MON))?.intake).toBe(500);
  });

  it("defaults to today in the user's time zone", async () => {
    const userId = await createUser(pool, { maintenance: 2000, timeZone: 'Pacific/Kiritimati' });
    const { rows } = await pool.query<{ today: string }>(
      `SELECT (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS today`,
    );
    expect((await getWeeklyDeficit(pool, userId))?.asOf).toBe(rows[0]?.today);
  });

  it('returns null for a user without a profile', async () => {
    const userId = await createUser(pool);
    expect(await getWeeklyDeficit(pool, userId, MON)).toBeNull();
  });
});

async function trainingUser() {
  const userId = await createUser(pool, { maintenance: 2500 });
  const bench = await createExercise(pool, userId, 'Bench Press');
  const squat = await createExercise(pool, userId, 'Back Squat');
  const { programId, dayIds } = await createProgramWithDays(pool, userId, ['Heavy', 'Volume']);
  const [heavy = '', volume = ''] = dayIds;
  const log = async (
    date: string,
    dayId: string,
    sets: [exerciseId: string, reps: number, weight: number][],
  ) => {
    const workoutId = await createWorkout(pool, userId, {
      localDate: date,
      programId,
      programDayId: dayId,
    });
    for (const [index, [exerciseId, reps, weightLbs]] of sets.entries()) {
      await insertWorkoutSet(pool, userId, {
        workoutId,
        exerciseId,
        setNumber: index + 1,
        reps,
        weightLbs,
      });
    }
    return workoutId;
  };
  return { userId, bench, squat, heavy, volume, log };
}

describe('getStrengthTrend', () => {
  it('returns the best set per day, overall or for one program day', async () => {
    const t = await trainingUser();
    await t.log('2026-12-07', t.heavy, [
      [t.bench, 5, 225],
      [t.bench, 3, 235], // 258.5 < 262.5
      [t.squat, 5, 315],
    ]);
    await t.log('2026-12-10', t.volume, [[t.bench, 10, 185]]); // 246.67
    await t.log('2026-12-14', t.heavy, [[t.bench, 5, 230]]); // 268.33

    const overall = await getStrengthTrend(pool, t.userId, {
      exerciseId: t.bench,
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(overall.map((p) => [p.localDate, p.estimated1rm, p.weightLbs, p.reps])).toEqual([
      ['2026-12-07', 262.5, 225, 5],
      ['2026-12-10', 246.67, 185, 10],
      ['2026-12-14', 268.33, 230, 5],
    ]);

    const heavyOnly = await getStrengthTrend(pool, t.userId, {
      exerciseId: t.bench,
      programDayId: t.heavy,
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(heavyOnly.map((p) => p.localDate)).toEqual(['2026-12-07', '2026-12-14']);

    const ranged = await getStrengthTrend(pool, t.userId, {
      exerciseId: t.bench,
      from: '2026-12-08',
      to: '2026-12-12',
    });
    expect(ranged.map((p) => p.localDate)).toEqual(['2026-12-10']);
  });

  it('excludes soft-deleted sets and workouts', async () => {
    const t = await trainingUser();
    const w1 = await t.log('2026-12-07', t.heavy, [[t.bench, 5, 225]]);
    await t.log('2026-12-10', t.heavy, [[t.bench, 5, 200]]);
    await pool.query('UPDATE workouts SET deleted_at = now() WHERE id = $1', [w1]);
    const points = await getStrengthTrend(pool, t.userId, {
      exerciseId: t.bench,
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(points.map((p) => p.localDate)).toEqual(['2026-12-10']);
  });
});

describe('getWeeklyVolume', () => {
  it('sums reps x weight per exercise per ISO week (Monday start)', async () => {
    const t = await trainingUser();
    await t.log('2026-12-13', t.heavy, [[t.bench, 5, 200]]); // Sunday: week of Dec 7
    await t.log('2026-12-14', t.heavy, [
      [t.bench, 5, 200],
      [t.bench, 5, 200],
      [t.squat, 5, 300],
    ]); // Monday: week of Dec 14
    await t.log('2026-12-20', t.volume, [[t.bench, 10, 150]]); // Sunday: still week of Dec 14

    const volume = await getWeeklyVolume(pool, t.userId, { from: '2026-12-01', to: '2026-12-31' });
    expect(volume.map((v) => [v.weekStart, v.exerciseName, v.sets, v.reps, v.volumeLbs])).toEqual([
      ['2026-12-07', 'Bench Press', 1, 5, 1000],
      ['2026-12-14', 'Back Squat', 1, 5, 1500],
      ['2026-12-14', 'Bench Press', 3, 20, 3500],
    ]);
  });
});

describe('user isolation', () => {
  it("never returns another user's rows from any query", async () => {
    const alice = await trainingUser();
    const bob = await trainingUser();
    for (const t of [alice, bob]) {
      await t.log(MON, t.heavy, [[t.bench, 5, t === alice ? 100 : 300]]);
      await addFood(pool, t.userId, MON, t === alice ? 1000 : 4000);
    }

    expect((await getWeeklyDeficit(pool, alice.userId, MON))?.intake).toBe(1000);

    const aliceTrend = await getStrengthTrend(pool, alice.userId, {
      exerciseId: alice.bench,
      from: MON,
      to: SUN,
    });
    expect(aliceTrend.map((p) => p.weightLbs)).toEqual([100]);

    // Alice asking with Bob's exercise or program day ids gets nothing back.
    expect(
      await getStrengthTrend(pool, alice.userId, { exerciseId: bob.bench, from: MON, to: SUN }),
    ).toEqual([]);
    expect(
      await getStrengthTrend(pool, alice.userId, {
        exerciseId: bob.bench,
        programDayId: bob.heavy,
        from: MON,
        to: SUN,
      }),
    ).toEqual([]);

    const aliceVolume = await getWeeklyVolume(pool, alice.userId, { from: MON, to: SUN });
    expect(aliceVolume).toHaveLength(1);
    expect(aliceVolume[0]).toMatchObject({ exerciseId: alice.bench, volumeLbs: 500 });
  });
});
