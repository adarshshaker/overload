import type pg from 'pg';

import { hashPassword } from '../auth/password.js';
import { withTransaction } from '../db.js';
import { insertWorkoutSet } from './queries/workout-sets.js';

export const DEMO_EMAIL = 'demo@overload.test';
const DEMO_TIME_ZONE = 'America/New_York';
const WEEKS = 12;

/** Deterministic PRNG (mulberry32) so every seed run produces the same data. */
function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: (min: number, max: number) => min + next() * (max - min),
    int: (min: number, max: number) => Math.floor(min + next() * (max - min + 1)),
    chance: (p: number) => next() < p,
  };
}

const round = (value: number, step: number) => Math.round(value / step) * step;

/** 'YYYY-MM-DD' plus n days, computed in UTC so no local time zone can shift it. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Mifflin-St Jeor BMR x activity multiplier, from imperial inputs. */
export function maintenanceCalories(p: {
  sex: 'male' | 'female';
  weightLbs: number;
  heightInches: number;
  age: number;
  activityLevel: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
}): number {
  const kg = p.weightLbs * 0.45359237;
  const cm = p.heightInches * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * p.age + (p.sex === 'male' ? 5 : -161);
  const multiplier = {
    sedentary: 1.2,
    light: 1.375,
    moderate: 1.55,
    active: 1.725,
    very_active: 1.9,
  }[p.activityLevel];
  return Math.round(bmr * multiplier);
}

interface ExerciseSpec {
  key: string;
  name: string;
  equipment: 'barbell' | 'dumbbell' | 'machine' | 'cable' | 'bodyweight';
  pattern: 'bilateral' | 'unilateral';
  muscle: string;
  startWeight: number;
  increment: number;
}

const EXERCISES: ExerciseSpec[] = [
  {
    key: 'bench',
    name: 'Bench Press',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'chest',
    startWeight: 185,
    increment: 5,
  },
  {
    key: 'squat',
    name: 'Back Squat',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'quads',
    startWeight: 245,
    increment: 5,
  },
  {
    key: 'deadlift',
    name: 'Deadlift',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'back',
    startWeight: 295,
    increment: 10,
  },
  {
    key: 'ohp',
    name: 'Overhead Press',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'shoulders',
    startWeight: 115,
    increment: 5,
  },
  {
    key: 'row',
    name: 'Barbell Row',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'back',
    startWeight: 155,
    increment: 5,
  },
  {
    key: 'incline',
    name: 'Incline Dumbbell Press',
    equipment: 'dumbbell',
    pattern: 'bilateral',
    muscle: 'chest',
    startWeight: 60,
    increment: 5,
  },
  {
    key: 'rdl',
    name: 'Romanian Deadlift',
    equipment: 'barbell',
    pattern: 'bilateral',
    muscle: 'hamstrings',
    startWeight: 205,
    increment: 10,
  },
  {
    key: 'pulldown',
    name: 'Lat Pulldown',
    equipment: 'cable',
    pattern: 'bilateral',
    muscle: 'back',
    startWeight: 140,
    increment: 5,
  },
  {
    key: 'legpress',
    name: 'Leg Press',
    equipment: 'machine',
    pattern: 'bilateral',
    muscle: 'quads',
    startWeight: 360,
    increment: 10,
  },
  {
    key: 'split',
    name: 'Bulgarian Split Squat',
    equipment: 'dumbbell',
    pattern: 'unilateral',
    muscle: 'quads',
    startWeight: 40,
    increment: 5,
  },
  {
    key: 'curl',
    name: 'Dumbbell Curl',
    equipment: 'dumbbell',
    pattern: 'bilateral',
    muscle: 'biceps',
    startWeight: 30,
    increment: 5,
  },
  {
    key: 'pushdown',
    name: 'Triceps Pushdown',
    equipment: 'cable',
    pattern: 'bilateral',
    muscle: 'triceps',
    startWeight: 50,
    increment: 5,
  },
];

interface Prescription {
  exercise: string;
  sets: number;
  repMin: number;
  repMax: number;
  rpe: number;
  /** Fraction of the exercise's base weight used on this day (heavy vs. volume days). */
  intensity: number;
}

/** Upper/Lower, four days a week. Bench and squat appear on two days at different intensities. */
const PROGRAM_DAYS: { name: string; isoDow: number; exercises: Prescription[] }[] = [
  {
    name: 'Upper A (Strength)',
    isoDow: 1,
    exercises: [
      { exercise: 'bench', sets: 4, repMin: 4, repMax: 6, rpe: 8.5, intensity: 1 },
      { exercise: 'row', sets: 4, repMin: 6, repMax: 8, rpe: 8, intensity: 1 },
      { exercise: 'ohp', sets: 3, repMin: 6, repMax: 8, rpe: 8, intensity: 1 },
      { exercise: 'curl', sets: 3, repMin: 10, repMax: 12, rpe: 9, intensity: 1 },
    ],
  },
  {
    name: 'Lower A (Strength)',
    isoDow: 2,
    exercises: [
      { exercise: 'squat', sets: 4, repMin: 4, repMax: 6, rpe: 8.5, intensity: 1 },
      { exercise: 'rdl', sets: 3, repMin: 6, repMax: 8, rpe: 8, intensity: 1 },
      { exercise: 'legpress', sets: 3, repMin: 10, repMax: 12, rpe: 8.5, intensity: 1 },
    ],
  },
  {
    name: 'Upper B (Volume)',
    isoDow: 4,
    exercises: [
      { exercise: 'bench', sets: 3, repMin: 8, repMax: 10, rpe: 8, intensity: 0.82 },
      { exercise: 'incline', sets: 3, repMin: 8, repMax: 12, rpe: 8.5, intensity: 1 },
      { exercise: 'pulldown', sets: 4, repMin: 8, repMax: 12, rpe: 8.5, intensity: 1 },
      { exercise: 'pushdown', sets: 3, repMin: 10, repMax: 15, rpe: 9, intensity: 1 },
    ],
  },
  {
    name: 'Lower B (Volume)',
    isoDow: 5,
    exercises: [
      { exercise: 'deadlift', sets: 3, repMin: 3, repMax: 5, rpe: 8.5, intensity: 1 },
      { exercise: 'squat', sets: 3, repMin: 8, repMax: 10, rpe: 8, intensity: 0.8 },
      { exercise: 'split', sets: 3, repMin: 8, repMax: 12, rpe: 8.5, intensity: 1 },
    ],
  },
];

const MEALS = [
  { name: 'Breakfast', share: 0.25 },
  { name: 'Lunch', share: 0.3 },
  { name: 'Dinner', share: 0.35 },
  { name: 'Snack', share: 0.1 },
] as const;
const FOOD_SOURCES = ['manual', 'barcode', 'food_photo', 'label_photo', 'ai_estimate'] as const;

export interface SeedSummary {
  userId: string;
  weeks: number;
  firstDate: string;
  lastDate: string;
  workouts: number;
  sets: number;
  prSets: number;
  foodLogs: number;
  backgroundUsers: number;
}

/**
 * Creates (or recreates) the demo user with 12 weeks of training, food, water, body weight,
 * sleep and recovery data ending on the last completed Sunday in the user's time zone.
 * Runs in one transaction: either all of it is written or none of it.
 */
export async function seedDemo(
  pool: pg.Pool,
  options: { password: string; backgroundUsers?: number },
): Promise<SeedSummary> {
  const passwordHash = await hashPassword(options.password);
  const rand = createRandom(20261231);

  return withTransaction(pool, async (client) => {
    // The pool's 5-second statement timeout guards the API's request path. The seed is a
    // one-off bulk load (thousands of rows per statement with background users), so it lifts
    // the limit for its own transaction only.
    await client.query("SET LOCAL statement_timeout = '5min'");
    await client.query('DELETE FROM users WHERE email = $1', [DEMO_EMAIL]);

    const user = await client.query<{ id: string; today: string }>(
      `INSERT INTO users (email, password_hash, time_zone) VALUES ($1, $2, $3)
       RETURNING id, (now() AT TIME ZONE time_zone)::date::text AS today`,
      [DEMO_EMAIL, passwordHash, DEMO_TIME_ZONE],
    );
    const { id: userId, today } = user.rows[0] ?? { id: '', today: '' };

    // 12 full ISO weeks ending on the most recent completed Sunday.
    const todayIsoDow = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const lastDate = addDays(today, -todayIsoDow);
    const firstDate = addDays(lastDate, -(WEEKS * 7 - 1));
    const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDays(firstDate, i));

    // Profile: 32-year-old, 5'10", starting at 190 lbs, cutting toward ~181.
    const startWeight = 190;
    const maintenance = maintenanceCalories({
      sex: 'male',
      weightLbs: startWeight,
      heightInches: 70,
      age: 32,
      activityLevel: 'moderate',
    });
    await client.query(
      `INSERT INTO user_profile (user_id, birth_year, sex, height_inches, weight_lbs, activity_level,
         maintenance_calories, adaptive_maintenance_calories, health_data_ai_consent)
       VALUES ($1, 1994, 'male', 70, $2, 'moderate', $3, $4, true)`,
      [userId, startWeight, maintenance, maintenance - 70],
    );

    await client.query(
      `INSERT INTO user_equipment (user_id, equipment_type, increments_lbs)
       SELECT $1, t.equipment_type, t.increments FROM unnest($2::text[], $3::jsonb[]) AS t (equipment_type, increments)`,
      [
        userId,
        ['barbell', 'dumbbell', 'machine', 'cable'],
        [
          JSON.stringify([45, 35, 25, 10, 5, 2.5]),
          JSON.stringify(Array.from({ length: 24 }, (_, i) => (i + 1) * 5)),
          JSON.stringify([10]),
          JSON.stringify([5]),
        ],
      ],
    );

    const exerciseIds = new Map<string, string>();
    for (const ex of EXERCISES) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO exercises (user_id, name, equipment_type, movement_pattern, muscle_group)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [userId, ex.name, ex.equipment, ex.pattern, ex.muscle],
      );
      exerciseIds.set(ex.key, res.rows[0]?.id ?? '');
    }
    const exerciseId = (key: string) => exerciseIds.get(key) ?? '';
    const spec = (key: string): ExerciseSpec => {
      const found = EXERCISES.find((ex) => ex.key === key);
      if (!found) throw new Error(`unknown exercise ${key}`);
      return found;
    };

    const program = await client.query<{ id: string }>(
      `INSERT INTO programs (user_id, name, description, is_active)
       VALUES ($1, 'Upper/Lower 4x', 'Four-day upper/lower split with heavy and volume days.', true)
       RETURNING id`,
      [userId],
    );
    const programId = program.rows[0]?.id ?? '';

    const dayIds: string[] = [];
    for (const [index, day] of PROGRAM_DAYS.entries()) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO program_days (user_id, program_id, name, day_order) VALUES ($1, $2, $3, $4) RETURNING id`,
        [userId, programId, day.name, index + 1],
      );
      const dayId = res.rows[0]?.id ?? '';
      dayIds.push(dayId);
      for (const [position, p] of day.exercises.entries()) {
        await client.query(
          `INSERT INTO program_day_exercises (user_id, program_day_id, exercise_id, position,
             target_sets, rep_range_min, rep_range_max, target_rpe)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [userId, dayId, exerciseId(p.exercise), position + 1, p.sets, p.repMin, p.repMax, p.rpe],
        );
      }
    }

    // Training: double progression. Reps climb through the range; at the top, weight goes up.
    // Week 7 is a deload at 90%. Roughly 5% of sessions are skipped.
    const progress = new Map<string, { weight: number; reps: number }>();
    let workouts = 0;
    let sets = 0;
    let prSets = 0;
    const recommendations: unknown[][] = [];

    for (const [dayIndex, date] of days.entries()) {
      const week = Math.floor(dayIndex / 7) + 1;
      const isoDow = (dayIndex % 7) + 1;
      const programDayIndex = PROGRAM_DAYS.findIndex((d) => d.isoDow === isoDow);
      if (programDayIndex < 0) continue;
      const programDay = PROGRAM_DAYS.at(programDayIndex);
      const programDayId = dayIds.at(programDayIndex);
      if (!programDay || !programDayId || rand.chance(0.05)) continue;

      const startMinutes = 17 * 60 + 30 + rand.int(0, 90);
      const durationMinutes = rand.int(55, 80);
      const workout = await client.query<{ id: string; started_at: Date }>(
        `INSERT INTO workouts (user_id, program_id, program_day_id, program_name, program_day_name,
           local_date, started_at, ended_at, duration_minutes)
         SELECT $1, $2, $3, 'Upper/Lower 4x', $4, $5::date,
                ($5::date + make_interval(mins => $6)) AT TIME ZONE $7,
                ($5::date + make_interval(mins => $6 + $8)) AT TIME ZONE $7,
                $8
         RETURNING id, started_at`,
        [
          userId,
          programId,
          programDayId,
          programDay.name,
          date,
          startMinutes,
          DEMO_TIME_ZONE,
          durationMinutes,
        ],
      );
      const workoutRow = workout.rows[0];
      if (!workoutRow) continue;
      workouts += 1;

      let minute = 0;
      for (const p of programDay.exercises) {
        const ex = spec(p.exercise);
        const key = `${p.exercise}:${programDayId}`;
        const state = progress.get(key) ?? {
          weight: round(ex.startWeight * p.intensity, ex.increment),
          reps: p.repMin,
        };
        const deload = week === 7 ? 0.9 : 1;
        const plannedWeight = round(state.weight * deload, ex.increment);

        for (let setNumber = 1; setNumber <= p.sets; setNumber++) {
          minute += rand.int(2, 4);
          // Later sets sometimes fall a rep short as fatigue builds.
          const reps = Math.max(1, state.reps - (setNumber > 2 && rand.chance(0.3) ? 1 : 0));
          const rpe = Math.min(
            10,
            round(p.rpe - 1 + setNumber * 0.5 + rand.between(-0.5, 0.5), 0.5),
          );
          const inserted = await insertWorkoutSet({ client }, userId, {
            workoutId: workoutRow.id,
            exerciseId: exerciseId(p.exercise),
            setNumber,
            reps,
            weightLbs: plannedWeight,
            rpe,
            performedAt: new Date(workoutRow.started_at.getTime() + minute * 60_000),
          });
          sets += 1;
          if (inserted.isPr) prSets += 1;
        }

        if (week >= WEEKS - 1) {
          const missed = rand.chance(0.15);
          recommendations.push([
            exerciseId(p.exercise),
            programDayId,
            date,
            plannedWeight,
            p.repMin,
            p.repMax,
            state.reps >= p.repMax
              ? 'Hit the top of the rep range last time: hold weight, aim for all sets at the top.'
              : 'Within the rep range: same weight, add a rep where possible.',
            missed ? plannedWeight - ex.increment : plannedWeight,
            state.reps,
            !missed,
          ]);
        }

        if (week !== 7) {
          const next =
            state.reps >= p.repMax
              ? { weight: state.weight + ex.increment, reps: p.repMin }
              : { weight: state.weight, reps: state.reps + 1 };
          progress.set(key, next);
        }
      }
    }

    if (recommendations.length > 0) {
      const cols = (i: number) => recommendations.map((r) => r.at(i));
      await client.query(
        `INSERT INTO progression_recommendations (user_id, exercise_id, program_day_id, for_date,
           recommended_weight_lbs, recommended_reps_min, recommended_reps_max, source, reason,
           actual_weight_lbs, actual_reps, followed)
         SELECT $1, e, d, f, w, rmin, rmax, 'rules', reason, aw, ar, fol
         FROM unnest($2::uuid[], $3::uuid[], $4::date[], $5::numeric[], $6::int[], $7::int[],
                     $8::text[], $9::numeric[], $10::int[], $11::boolean[])
              AS t (e, d, f, w, rmin, rmax, reason, aw, ar, fol)`,
        [
          userId,
          cols(0),
          cols(1),
          cols(2),
          cols(3),
          cols(4),
          cols(5),
          cols(6),
          cols(7),
          cols(8),
          cols(9),
        ],
      );
    }

    // Nutrition: a ~500 kcal/day deficit on weekdays, looser weekends, 4 meals a day.
    const food: {
      date: string;
      meal: string;
      kcal: number;
      p: number;
      c: number;
      f: number;
      source: string;
      barcode: string | null;
    }[] = [];
    const water: { date: string; oz: number }[] = [];
    const weights: { date: string; lbs: number }[] = [];
    const sleep: unknown[][] = [];
    const recovery: { date: string; score: number; inputs: string }[] = [];

    for (const [dayIndex, date] of days.entries()) {
      const isoDow = (dayIndex % 7) + 1;
      const weekend = isoDow >= 6;
      const dayTarget = maintenance - 500 + (weekend ? rand.int(200, 700) : rand.int(-200, 200));
      for (const meal of MEALS) {
        if (meal.name === 'Snack' && rand.chance(0.25)) continue;
        const kcal = Math.max(50, Math.round(dayTarget * meal.share * rand.between(0.85, 1.15)));
        const source = FOOD_SOURCES[rand.int(0, FOOD_SOURCES.length - 1)] ?? 'manual';
        food.push({
          date,
          meal: meal.name,
          kcal,
          p: round((kcal * 0.3) / 4, 0.1),
          c: round((kcal * 0.42) / 4, 0.1),
          f: round((kcal * 0.28) / 9, 0.1),
          source,
          barcode: source === 'barcode' ? String(rand.int(10_000_000, 99_999_999)) + '0000' : null,
        });
      }

      const servings = rand.int(4, 7);
      for (let i = 0; i < servings; i++) water.push({ date, oz: round(rand.between(8, 24), 0.5) });

      // Steady ~0.75 lb/week loss with day-to-day water-weight noise; most days weighed.
      if (rand.chance(0.9)) {
        const trend = startWeight - (dayIndex / 7) * 0.75;
        weights.push({
          date,
          lbs: round(trend + rand.between(-1.2, 1.2) + (weekend ? 0.6 : 0), 0.1),
        });
      }

      const bedMinutes = 22 * 60 + 45 + rand.int(-40, 60);
      const duration = rand.int(370, 500);
      const awake = rand.int(10, 40);
      const deep = Math.round((duration - awake) * rand.between(0.13, 0.22));
      const rem = Math.round((duration - awake) * rand.between(0.18, 0.26));
      const light = duration - awake - deep - rem;
      const restingHr = rand.int(50, 60);
      const hrv = round(rand.between(45, 85), 0.1);
      sleep.push([date, bedMinutes, duration, deep, rem, light, awake, restingHr, hrv]);

      const score = Math.max(
        0,
        Math.min(
          100,
          Math.round(40 + (duration - 360) * 0.15 + (hrv - 45) * 0.6 - (restingHr - 50) * 1.5),
        ),
      );
      recovery.push({
        date,
        score,
        inputs: JSON.stringify({ sleepMinutes: duration, hrvMs: hrv, restingHr, model: 'demo-v0' }),
      });
    }

    await client.query(
      `INSERT INTO food_logs (user_id, local_date, meal_name, calories, protein_g, carbs_g, fat_g, source, barcode)
       SELECT $1, d, m, k, p, c, f, s, b
       FROM unnest($2::date[], $3::text[], $4::int[], $5::numeric[], $6::numeric[], $7::numeric[], $8::text[], $9::text[])
            AS t (d, m, k, p, c, f, s, b)`,
      [
        userId,
        food.map((r) => r.date),
        food.map((r) => r.meal),
        food.map((r) => r.kcal),
        food.map((r) => r.p),
        food.map((r) => r.c),
        food.map((r) => r.f),
        food.map((r) => r.source),
        food.map((r) => r.barcode),
      ],
    );
    await client.query(
      `INSERT INTO water_logs (user_id, local_date, amount_oz)
       SELECT $1, d, oz FROM unnest($2::date[], $3::numeric[]) AS t (d, oz)`,
      [userId, water.map((r) => r.date), water.map((r) => r.oz)],
    );
    await client.query(
      `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs)
       SELECT $1, d, w FROM unnest($2::date[], $3::numeric[]) AS t (d, w)`,
      [userId, weights.map((r) => r.date), weights.map((r) => r.lbs)],
    );
    const col = (i: number) => sleep.map((r) => r.at(i));
    // Bedtime is on the previous evening; local_date is the morning the night ended.
    await client.query(
      `INSERT INTO sleep_logs (user_id, local_date, sleep_start, sleep_end, duration_minutes,
         deep_minutes, rem_minutes, light_minutes, awake_minutes, resting_hr, hrv_ms, source)
       SELECT $1, d,
              ((d - 1) + make_interval(mins => bed)) AT TIME ZONE $11,
              ((d - 1) + make_interval(mins => bed + dur)) AT TIME ZONE $11,
              dur, deep, rem, light, awake, hr, hrv, 'healthkit'
       FROM unnest($2::date[], $3::int[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[],
                   $9::int[], $10::numeric[]) AS t (d, bed, dur, deep, rem, light, awake, hr, hrv)`,
      [
        userId,
        col(0),
        col(1),
        col(2),
        col(3),
        col(4),
        col(5),
        col(6),
        col(7),
        col(8),
        DEMO_TIME_ZONE,
      ],
    );
    await client.query(
      `INSERT INTO recovery_scores (user_id, local_date, score, inputs)
       SELECT $1, d, s, i FROM unnest($2::date[], $3::int[], $4::jsonb[]) AS t (d, s, i)`,
      [
        userId,
        recovery.map((r) => r.date),
        recovery.map((r) => r.score),
        recovery.map((r) => r.inputs),
      ],
    );

    const conversation = await client.query<{ id: string }>(
      `INSERT INTO coach_conversations (user_id, title) VALUES ($1, 'Bench plateau') RETURNING id`,
      [userId],
    );
    const conversationId = conversation.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO coach_messages (user_id, conversation_id, role, content, created_at)
       VALUES ($1, $2, 'user', 'My bench has stalled for two weeks. Should I change anything?', now() - interval '2 minutes'),
              ($1, $2, 'assistant', 'Your volume-day bench is still progressing, and the heavy day stalled during your cut. Holding weight and adding a back-off set is a reasonable next step.', now() - interval '1 minute')`,
      [userId, conversationId],
    );
    await client.query(
      `INSERT INTO coach_proposals (user_id, conversation_id, program_id, proposal)
       VALUES ($1, $2, $3, $4)`,
      [
        userId,
        conversationId,
        programId,
        JSON.stringify({
          change: 'add_set',
          programDay: 'Upper A (Strength)',
          exercise: 'Bench Press',
          targetSets: 5,
        }),
      ],
    );

    const backgroundUsers = options.backgroundUsers ?? 0;
    if (backgroundUsers > 0) {
      await seedBackgroundUsers(client, backgroundUsers, firstDate, lastDate);
    }

    return {
      userId,
      weeks: WEEKS,
      firstDate,
      lastDate,
      workouts,
      sets,
      prSets,
      foodLogs: food.length,
      backgroundUsers,
    };
  });
}

/**
 * Bulk "other users" with plausible training and food logs, written set-based in SQL, so table
 * sizes and selectivity look like production when checking query plans. Their password hash is
 * deliberately malformed, so they can never log in.
 */
async function seedBackgroundUsers(
  client: pg.PoolClient,
  count: number,
  firstDate: string,
  lastDate: string,
): Promise<void> {
  await client.query('DELETE FROM users WHERE email LIKE $1', ['load-%@overload.test']);
  await client.query(`CREATE TEMP TABLE bg_users (id uuid PRIMARY KEY) ON COMMIT DROP`);
  await client.query(
    `WITH ins AS (
       INSERT INTO users (email, password_hash, time_zone)
       SELECT 'load-' || g || '@overload.test', '$argon2id$disabled', 'UTC'
       FROM generate_series(1, $1::int) AS g
       RETURNING id)
     INSERT INTO bg_users SELECT id FROM ins`,
    [count],
  );
  await client.query(
    `INSERT INTO user_profile (user_id, birth_year, sex, height_inches, weight_lbs, activity_level,
       maintenance_calories)
     SELECT id, 1970 + (random() * 35)::int, CASE WHEN random() < 0.5 THEN 'male' ELSE 'female' END,
            60 + (random() * 16)::int, 130 + (random() * 100)::int, 'moderate', 1800 + (random() * 1400)::int
     FROM bg_users`,
  );
  await client.query(
    `INSERT INTO exercises (user_id, name, equipment_type, movement_pattern, muscle_group)
     SELECT u.id, e.name, e.equipment, 'bilateral', e.muscle
     FROM bg_users u
     CROSS JOIN (VALUES ('Bench Press', 'barbell', 'chest'), ('Back Squat', 'barbell', 'quads'),
                        ('Deadlift', 'barbell', 'back'), ('Overhead Press', 'barbell', 'shoulders'),
                        ('Lat Pulldown', 'cable', 'back'), ('Leg Press', 'machine', 'quads'))
          AS e (name, equipment, muscle)`,
  );
  await client.query(
    `INSERT INTO workouts (user_id, local_date, started_at, duration_minutes)
     SELECT u.id, d::date, d + interval '18 hours', 60
     FROM bg_users u
     CROSS JOIN generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') AS d
     WHERE extract(isodow FROM d) IN (1, 2, 4, 5) AND random() < 0.9`,
    [firstDate, lastDate],
  );
  await client.query(
    `INSERT INTO workout_sets (user_id, workout_id, exercise_id, set_number, reps, weight_lbs)
     SELECT w.user_id, w.id, e.id, s, 5 + (random() * 7)::int, round((45 + random() * 255)::numeric / 5) * 5
     FROM workouts w
     JOIN bg_users u ON u.id = w.user_id
     JOIN exercises e ON e.user_id = w.user_id
     CROSS JOIN generate_series(1, 3) AS s`,
  );
  await client.query(
    `INSERT INTO food_logs (user_id, local_date, meal_name, calories, protein_g, carbs_g, fat_g, source)
     SELECT u.id, d::date, m.name, 200 + (random() * 800)::int, 30, 60, 20, 'manual'
     FROM bg_users u
     CROSS JOIN generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') AS d
     CROSS JOIN (VALUES ('Breakfast'), ('Lunch'), ('Dinner'), ('Snack')) AS m (name)`,
    [firstDate, lastDate],
  );
}
