import type {
  BodyWeightLog,
  ErrorResponse,
  Exercise,
  FoodLog,
  Page,
  Program,
  ProgramDay,
  ProgramDayExercise,
  SyncChange,
  SyncPullResponse,
  UserEquipment,
  WaterLog,
  Workout,
  WorkoutSet,
} from '@overload/shared';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

import { createRoutes } from '../../src/app.js';
import { uuidv7 } from '../../src/ids.js';
import { testConfig } from '../helpers.js';
import { call, registerUser, type TestUser, useApi } from './api.js';

const { app, pool } = useApi();

const exerciseBody = {
  name: 'Bench Press',
  equipmentType: 'barbell',
  movementPattern: 'bilateral',
  muscleGroup: 'chest',
} as const;

interface Resources {
  exercise: Exercise;
  program: Program;
  day: ProgramDay;
  dayExercise: ProgramDayExercise;
  workout: Workout;
  set: WorkoutSet;
  equipment: UserEquipment;
  bodyWeight: BodyWeightLog;
  water: WaterLog;
  food: FoodLog;
}

async function createResources(user: TestUser): Promise<Resources> {
  const exercise = await call<Exercise>(app, user, 'post', '/exercises', { body: exerciseBody });
  const program = await call<Program>(app, user, 'post', '/programs', { body: { name: 'P' } });
  const day = await call<ProgramDay>(app, user, 'post', `/programs/${program.id}/days`, {
    body: { name: 'D' },
  });
  const dayExercise = await call<ProgramDayExercise>(
    app,
    user,
    'post',
    `/program-days/${day.id}/exercises`,
    {
      body: { exerciseId: exercise.id, targetSets: 3, repRangeMin: 5, repRangeMax: 8 },
    },
  );
  const workout = await call<Workout>(app, user, 'post', '/workouts', {
    body: { programDayId: day.id, localDate: '2026-12-14' },
  });
  const set = await call<WorkoutSet>(app, user, 'post', `/workouts/${workout.id}/sets`, {
    body: { exerciseId: exercise.id, setNumber: 1, reps: 5, weightLbs: 225 },
  });
  const equipment = await call<UserEquipment>(app, user, 'post', '/equipment', {
    body: { equipmentType: 'machine', incrementsLbs: [10] },
  });
  const bodyWeight = await call<BodyWeightLog>(app, user, 'post', '/body-weight', {
    body: { localDate: '2026-12-14', weightLbs: 180 },
  });
  const water = await call<WaterLog>(app, user, 'post', '/water', {
    body: { localDate: '2026-12-14', amountOz: 16 },
  });
  const food = await call<FoodLog>(app, user, 'post', '/food-logs', {
    body: { localDate: '2026-12-14', mealName: 'Lunch', calories: 500 },
  });
  return { exercise, program, day, dayExercise, workout, set, equipment, bodyWeight, water, food };
}

/** Highest sync_version over every row user A owns: unchanged means nothing of A's was touched. */
async function versionOf(userId: string): Promise<number> {
  const { rows } = await pool.query<{ v: number | null }>(
    `SELECT max(v) AS v FROM (
       SELECT max(sync_version) AS v FROM exercises WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM programs WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM program_days WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM program_day_exercises WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM workouts WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM workout_sets WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM personal_records WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM user_equipment WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM body_weight_logs WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM water_logs WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM food_logs WHERE user_id = $1) x`,
    [userId],
  );
  return rows[0]?.v ?? 0;
}

let a: TestUser;
let b: TestUser;
let ra: Resources;
let rb: Resources;
let aVersion: number;

beforeAll(async () => {
  a = await registerUser(app);
  b = await registerUser(app);
  ra = await createResources(a);
  rb = await createResources(b);
  aVersion = await versionOf(a.userId);
});

const range = { from: '2026-12-01', to: '2026-12-31' };

/** Every authenticated route with an :id, called by B with A's id and an otherwise valid request. */
function idRouteCases(): Record<
  string,
  { id: string; body?: object; query?: Record<string, string> }
> {
  return {
    'get /exercises/:id': { id: ra.exercise.id },
    'patch /exercises/:id': { id: ra.exercise.id, body: { notes: 'mine now' } },
    'delete /exercises/:id': { id: ra.exercise.id },
    'get /exercises/:id/trend': { id: ra.exercise.id, query: range },
    'get /exercises/:id/volume': { id: ra.exercise.id, query: range },
    'get /exercises/:id/last-session': { id: ra.exercise.id },
    'get /programs/:id': { id: ra.program.id },
    'patch /programs/:id': { id: ra.program.id, body: { name: 'mine now' } },
    'delete /programs/:id': { id: ra.program.id },
    'post /programs/:id/activate': { id: ra.program.id },
    'post /programs/:id/days': { id: ra.program.id, body: { name: 'mine now' } },
    'put /programs/:id/days/order': { id: ra.program.id, body: { ids: [ra.day.id] } },
    'get /program-days/:id': { id: ra.day.id },
    'patch /program-days/:id': { id: ra.day.id, body: { name: 'mine now' } },
    'delete /program-days/:id': { id: ra.day.id },
    'post /program-days/:id/exercises': {
      id: ra.day.id,
      body: { exerciseId: rb.exercise.id, targetSets: 3, repRangeMin: 5, repRangeMax: 8 },
    },
    'put /program-days/:id/exercises/order': { id: ra.day.id, body: { ids: [ra.dayExercise.id] } },
    'patch /program-day-exercises/:id': { id: ra.dayExercise.id, body: { targetSets: 1 } },
    'delete /program-day-exercises/:id': { id: ra.dayExercise.id },
    'get /workouts/:id': { id: ra.workout.id },
    'post /workouts/:id/finish': { id: ra.workout.id, body: {} },
    'post /workouts/:id/sets': {
      id: ra.workout.id,
      body: { exerciseId: rb.exercise.id, setNumber: 2, reps: 5, weightLbs: 500 },
    },
    'patch /sets/:id': { id: ra.set.id, body: { weightLbs: 1 } },
    'delete /sets/:id': { id: ra.set.id },
    'get /equipment/:id': { id: ra.equipment.id },
    'patch /equipment/:id': { id: ra.equipment.id, body: { incrementsLbs: [1] } },
    'delete /equipment/:id': { id: ra.equipment.id },
    'get /body-weight/:id': { id: ra.bodyWeight.id },
    'patch /body-weight/:id': { id: ra.bodyWeight.id, body: { weightLbs: 100 } },
    'delete /body-weight/:id': { id: ra.bodyWeight.id },
    'get /water/:id': { id: ra.water.id },
    'patch /water/:id': { id: ra.water.id, body: { amountOz: 1 } },
    'delete /water/:id': { id: ra.water.id },
    'get /food-logs/:id': { id: ra.food.id },
    'patch /food-logs/:id': { id: ra.food.id, body: { calories: 1 } },
    'delete /food-logs/:id': { id: ra.food.id },
  };
}

describe('authorization: user B against user A', () => {
  it('covers every authenticated route that takes an id', () => {
    const idRoutes = createRoutes(testConfig(), pool)
      .filter((r) => r.auth && r.path.includes(':id'))
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(Object.keys(idRouteCases()).sort()).toEqual(idRoutes);
  });

  it("gets 404 for every id route on A's resources, and changes nothing", async () => {
    for (const [key, testCase] of Object.entries(idRouteCases())) {
      const [method = 'get', template = ''] = key.split(' ');
      const path = template.replace(':id', testCase.id);
      let req = request(app)[method as 'get'](path).set(b.auth);
      if (testCase.query) req = req.query(testCase.query);
      const res = testCase.body ? await req.send(testCase.body) : await req;
      expect(res.status, `${key}: ${JSON.stringify(res.body)}`).toBe(404);
      expect((res.body as ErrorResponse).error.code, key).toBe('NOT_FOUND');
    }
    expect(await versionOf(a.userId)).toBe(aVersion);
    // A still sees everything intact.
    const workout = await call<{ sets: WorkoutSet[] }>(app, a, 'get', `/workouts/${ra.workout.id}`);
    expect(workout.sets.map((s) => s.weightLbs)).toEqual([225]);
  });

  it("gets 404 when a request body references A's rows", async () => {
    const cases: [string, string, object][] = [
      ['post', '/workouts', { programDayId: ra.day.id }],
      [
        'post',
        `/program-days/${rb.day.id}/exercises`,
        { exerciseId: ra.exercise.id, targetSets: 3, repRangeMin: 5, repRangeMax: 8 },
      ],
      ['patch', `/program-day-exercises/${rb.dayExercise.id}`, { exerciseId: ra.exercise.id }],
      [
        'post',
        `/workouts/${rb.workout.id}/sets`,
        { exerciseId: ra.exercise.id, setNumber: 2, reps: 5, weightLbs: 100 },
      ],
      ['patch', `/sets/${rb.set.id}`, { exerciseId: ra.exercise.id }],
      ['post', '/exercises', { ...exerciseBody, id: ra.exercise.id }],
      ['post', '/workouts', { id: ra.workout.id }],
      ['post', '/equipment', { id: ra.equipment.id, equipmentType: 'cable', incrementsLbs: [5] }],
      ['post', '/body-weight', { id: ra.bodyWeight.id, localDate: '2026-12-20', weightLbs: 150 }],
      ['post', '/water', { id: ra.water.id, localDate: '2026-12-20', amountOz: 1 }],
      [
        'post',
        '/food-logs',
        { id: ra.food.id, localDate: '2026-12-20', mealName: 'Mine', calories: 1 },
      ],
    ];
    for (const [method, path, body] of cases) {
      const res = await request(app)[method as 'post'](path).set(b.auth).send(body);
      expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(404);
    }
    const trend = await request(app)
      .get(`/exercises/${rb.exercise.id}/trend`)
      .query({ ...range, programDayId: ra.day.id })
      .set(b.auth);
    expect(trend.status).toBe(404);
    expect(await versionOf(a.userId)).toBe(aVersion);
  });

  it("never lists A's rows", async () => {
    const aIds = new Set(Object.values(ra).map((r: { id: string }) => r.id));
    const lists = [
      await call<Page<{ id: string }>>(app, b, 'get', '/exercises'),
      await call<Page<{ id: string }>>(app, b, 'get', '/programs'),
      await call<Page<{ id: string }>>(app, b, 'get', '/workouts', { query: range }),
      await call<Page<{ id: string; workoutSetId: string }>>(app, b, 'get', '/prs'),
      await call<Page<{ id: string }>>(app, b, 'get', '/equipment'),
      await call<Page<{ id: string }>>(app, b, 'get', '/body-weight', { query: range }),
      await call<Page<{ id: string }>>(app, b, 'get', '/water', { query: range }),
      await call<Page<{ id: string }>>(app, b, 'get', '/food-logs', { query: range }),
    ];
    for (const list of lists) {
      expect(list.items.length).toBeGreaterThan(0);
      for (const item of list.items) expect(aIds.has(item.id)).toBe(false);
    }
    const pull = await call<SyncPullResponse>(app, b, 'get', '/sync/pull');
    for (const change of pull.changes) expect(aIds.has(change.row.id)).toBe(false);
  });

  it("can't move or change A's rows through sync", async () => {
    const t = new Date().toISOString();
    const attempts: SyncChange[][] = [
      // Take over A's exercise.
      [
        {
          op: 'upsert',
          table: 'exercises',
          id: ra.exercise.id,
          fields: { name: 'stolen' },
          fieldTimestamps: { name: t },
        },
      ],
      // Move A's set into B's workout.
      [
        {
          op: 'upsert',
          table: 'workout_sets',
          id: ra.set.id,
          fields: { workoutId: rb.workout.id },
          fieldTimestamps: { workoutId: t },
        },
      ],
      // Delete A's workout.
      [{ op: 'delete', table: 'workouts', id: ra.workout.id, timestamp: t }],
      // New rows of B's pointing at A's rows.
      [
        {
          op: 'upsert',
          table: 'workout_sets',
          id: uuidv7(),
          fields: {
            workoutId: ra.workout.id,
            exerciseId: rb.exercise.id,
            setNumber: 1,
            reps: 1,
            weightLbs: 1,
          },
          fieldTimestamps: { workoutId: t, exerciseId: t, setNumber: t, reps: t, weightLbs: t },
        },
      ],
      [
        {
          op: 'upsert',
          table: 'workouts',
          id: uuidv7(),
          fields: { programDayId: ra.day.id, localDate: '2026-12-14', startedAt: t },
          fieldTimestamps: { programDayId: t, localDate: t, startedAt: t },
        },
      ],
      [
        {
          op: 'upsert',
          table: 'program_day_exercises',
          id: rb.dayExercise.id,
          fields: { exerciseId: ra.exercise.id },
          fieldTimestamps: { exerciseId: t },
        },
      ],
      [
        {
          op: 'upsert',
          table: 'program_days',
          id: rb.day.id,
          fields: { programId: ra.program.id },
          fieldTimestamps: { programId: t },
        },
      ],
    ];
    for (const changes of attempts) {
      // A harmless valid change rides along: the whole batch must be rejected.
      const batch: SyncChange[] = [
        {
          op: 'upsert',
          table: 'exercises',
          id: rb.exercise.id,
          fields: { notes: 'batch' },
          fieldTimestamps: { notes: t },
        },
        ...changes,
      ];
      const res = await request(app).post('/sync/push').set(b.auth).send({ changes: batch });
      expect(res.status, JSON.stringify(changes)).toBe(404);
      expect((res.body as ErrorResponse).error.code).toBe('NOT_FOUND');
    }
    expect(await versionOf(a.userId)).toBe(aVersion);
    const own = await call<Exercise>(app, b, 'get', `/exercises/${rb.exercise.id}`);
    expect(own.notes).toBeNull();
  });
});
