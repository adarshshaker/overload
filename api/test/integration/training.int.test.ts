import {
  type Exercise,
  type LastSessionResponse,
  type Page,
  type PersonalRecord,
  type Program,
  type ProgramDay,
  type ProgramDayExercise,
  type ProgramDetail,
  type Workout,
  type WorkoutDetail,
  type WorkoutSet,
} from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from '../../src/ids.js';
import { call, registerUser, type TestUser, useApi } from './api.js';

const { app } = useApi();

const bench = {
  name: 'Bench Press',
  equipmentType: 'barbell',
  movementPattern: 'bilateral',
  muscleGroup: 'chest',
} as const;

function createExercise(user: TestUser, body: object = bench) {
  return call<Exercise>(app, user, 'post', '/exercises', { body });
}

/** A program with Heavy and Volume days, bench on both. */
async function programSetup(user: TestUser) {
  const exercise = await createExercise(user);
  const program = await call<Program>(app, user, 'post', '/programs', { body: { name: 'PPL' } });
  const heavy = await call<ProgramDay>(app, user, 'post', `/programs/${program.id}/days`, {
    body: { name: 'Heavy' },
  });
  const volume = await call<ProgramDay>(app, user, 'post', `/programs/${program.id}/days`, {
    body: { name: 'Volume' },
  });
  return { exercise, program, heavy, volume };
}

async function startWorkout(user: TestUser, body: object) {
  return call<Workout>(app, user, 'post', '/workouts', { body });
}

function addSet(user: TestUser, workoutId: string, body: object) {
  return call<WorkoutSet>(app, user, 'post', `/workouts/${workoutId}/sets`, { body });
}

function prs(user: TestUser) {
  return call<Page<PersonalRecord>>(app, user, 'get', '/prs', { query: { limit: '200' } });
}

describe('exercises', () => {
  it('creates, reads, updates, lists and soft-deletes', async () => {
    const user = await registerUser(app);
    const id = uuidv7();
    const created = await createExercise(user, { ...bench, id, name: '  Bench Press  ' });
    expect(created).toMatchObject({ id, name: 'Bench Press', notes: null, deletedAt: null });

    const updated = await call<Exercise>(app, user, 'patch', `/exercises/${id}`, {
      body: { notes: 'Pause at the chest' },
    });
    expect(updated.notes).toBe('Pause at the chest');
    expect(updated.syncVersion).toBeGreaterThan(created.syncVersion);

    await call(app, user, 'delete', `/exercises/${id}`);
    await call(app, user, 'get', `/exercises/${id}`, { status: 404 });
    await call(app, user, 'patch', `/exercises/${id}`, { body: { notes: 'x' }, status: 404 });
    const list = await call<Page<Exercise>>(app, user, 'get', '/exercises');
    expect(list.items).toEqual([]);
  });

  it('rejects unknown fields, server-derived fields and duplicate ids or names', async () => {
    const user = await registerUser(app);
    await call(app, user, 'post', '/exercises', {
      body: { ...bench, userId: user.userId },
      status: 400,
    });
    const ex = await createExercise(user);
    await call(app, user, 'post', '/exercises', {
      body: { ...bench, id: ex.id, name: 'Other' },
      status: 409,
    });
    await call(app, user, 'post', '/exercises', { body: bench, status: 409 });
    await call(app, user, 'patch', `/exercises/${ex.id}`, { body: {}, status: 400 });
    await call(app, user, 'get', '/exercises', { query: { sort: 'name' }, status: 400 });
  });

  it('paginates with an opaque cursor', async () => {
    const user = await registerUser(app);
    for (let i = 0; i < 5; i += 1) await createExercise(user, { ...bench, name: `Ex ${i}` });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: Record<string, string> = { limit: '2', ...(cursor ? { cursor } : {}) };
      const page: Page<Exercise> = await call(app, user, 'get', '/exercises', { query });
      seen.push(...page.items.map((e) => e.name));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['Ex 0', 'Ex 1', 'Ex 2', 'Ex 3', 'Ex 4']);
    await call(app, user, 'get', '/exercises', { query: { cursor: 'garbage' }, status: 400 });
  });
});

describe('programs', () => {
  it('builds days and exercises, reorders them and returns the nested program', async () => {
    const user = await registerUser(app);
    const { exercise, program, heavy, volume } = await programSetup(user);
    expect([heavy.dayOrder, volume.dayOrder]).toEqual([1, 2]);
    const squat = await createExercise(user, { ...bench, name: 'Squat', muscleGroup: 'quads' });
    const a = await call<ProgramDayExercise>(
      app,
      user,
      'post',
      `/program-days/${heavy.id}/exercises`,
      {
        body: {
          exerciseId: exercise.id,
          targetSets: 3,
          repRangeMin: 5,
          repRangeMax: 8,
          targetRpe: 8.5,
        },
      },
    );
    const b = await call<ProgramDayExercise>(
      app,
      user,
      'post',
      `/program-days/${heavy.id}/exercises`,
      {
        body: { exerciseId: squat.id, targetSets: 4, repRangeMin: 3, repRangeMax: 5 },
      },
    );
    expect([a.position, b.position]).toEqual([1, 2]);
    await call(app, user, 'post', `/program-days/${heavy.id}/exercises`, {
      body: { exerciseId: squat.id, targetSets: 4, repRangeMin: 6, repRangeMax: 5 },
      status: 400,
    });

    const reordered = await call<ProgramDetail>(
      app,
      user,
      'put',
      `/programs/${program.id}/days/order`,
      {
        body: { ids: [volume.id, heavy.id] },
      },
    );
    expect(reordered.days.map((d) => [d.name, d.dayOrder])).toEqual([
      ['Volume', 1],
      ['Heavy', 2],
    ]);
    await call(app, user, 'put', `/programs/${program.id}/days/order`, {
      body: { ids: [volume.id] },
      status: 400,
    });

    const day = await call<{ exercises: ProgramDayExercise[] }>(
      app,
      user,
      'put',
      `/program-days/${heavy.id}/exercises/order`,
      { body: { ids: [b.id, a.id] } },
    );
    expect(day.exercises.map((e) => [e.exerciseId, e.position])).toEqual([
      [squat.id, 1],
      [exercise.id, 2],
    ]);

    const patched = await call<ProgramDayExercise>(
      app,
      user,
      'patch',
      `/program-day-exercises/${a.id}`,
      {
        body: { targetSets: 5, targetRpe: null },
      },
    );
    expect(patched).toMatchObject({ targetSets: 5, targetRpe: null });
    await call(app, user, 'delete', `/program-day-exercises/${a.id}`);
    const detail = await call<ProgramDetail>(app, user, 'get', `/programs/${program.id}`);
    expect(detail.days.find((d) => d.id === heavy.id)?.exercises.map((e) => e.id)).toEqual([b.id]);
  });

  it('keeps exactly one active program', async () => {
    const user = await registerUser(app);
    const p1 = await call<Program>(app, user, 'post', '/programs', { body: { name: 'One' } });
    const p2 = await call<Program>(app, user, 'post', '/programs', { body: { name: 'Two' } });
    expect(
      (await call<Program>(app, user, 'post', `/programs/${p1.id}/activate`, { status: 200 }))
        .isActive,
    ).toBe(true);
    await call(app, user, 'post', `/programs/${p2.id}/activate`, { status: 200 });
    const list = await call<Page<Program>>(app, user, 'get', '/programs');
    expect(list.items.map((p) => [p.name, p.isActive])).toEqual([
      ['One', false],
      ['Two', true],
    ]);
  });

  it('soft-deletes a program with its days and their exercises', async () => {
    const user = await registerUser(app);
    const { exercise, program, heavy } = await programSetup(user);
    const entry = await call<ProgramDayExercise>(
      app,
      user,
      'post',
      `/program-days/${heavy.id}/exercises`,
      {
        body: { exerciseId: exercise.id, targetSets: 3, repRangeMin: 5, repRangeMax: 8 },
      },
    );
    await call(app, user, 'delete', `/programs/${program.id}`);
    await call(app, user, 'get', `/programs/${program.id}`, { status: 404 });
    await call(app, user, 'get', `/program-days/${heavy.id}`, { status: 404 });
    await call(app, user, 'patch', `/program-day-exercises/${entry.id}`, {
      body: { targetSets: 2 },
      status: 404,
    });
  });
});

describe('workouts and sets', () => {
  it('starts with a program-day snapshot, logs sets, finishes and lists by date', async () => {
    const user = await registerUser(app, 'America/New_York');
    const { exercise, program, heavy } = await programSetup(user);
    const workout = await startWorkout(user, {
      programDayId: heavy.id,
      startedAt: '2026-12-14T23:00:00.000Z',
    });
    expect(workout).toMatchObject({
      programId: program.id,
      programDayId: heavy.id,
      programName: 'PPL',
      programDayName: 'Heavy',
      endedAt: null,
    });
    // Defaults to today in the user's time zone.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(
      new Date(),
    );
    expect(workout.localDate).toBe(today);

    const set = await addSet(user, workout.id, {
      exerciseId: exercise.id,
      setNumber: 1,
      reps: 5,
      weightLbs: 225,
    });
    expect(set).toMatchObject({ estimated1rm: 262.5, isPr: true, programDayId: heavy.id });
    // Server-derived fields are never accepted from the client.
    for (const derived of [{ isPr: true }, { estimated1rm: 999 }, { programDayId: heavy.id }]) {
      await call(app, user, 'post', `/workouts/${workout.id}/sets`, {
        body: { exerciseId: exercise.id, setNumber: 2, reps: 5, weightLbs: 225, ...derived },
        status: 400,
      });
    }

    const finished = await call<Workout>(app, user, 'post', `/workouts/${workout.id}/finish`, {
      body: { endedAt: '2026-12-15T00:05:00.000Z' },
      status: 200,
    });
    expect(finished).toMatchObject({ endedAt: '2026-12-15T00:05:00.000Z', durationMinutes: 65 });
    await call(app, user, 'post', `/workouts/${workout.id}/finish`, { body: {}, status: 409 });

    const detail = await call<WorkoutDetail>(app, user, 'get', `/workouts/${workout.id}`);
    expect(detail.sets.map((s) => s.id)).toContain(set.id);

    const old = await startWorkout(user, {
      localDate: '2026-11-01',
      startedAt: '2026-11-01T15:00:00Z',
    });
    const page = await call<Page<Workout>>(app, user, 'get', '/workouts', {
      query: { from: '2026-10-01', to: '2027-01-31', limit: '1' },
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe(workout.id);
    const next = await call<Page<Workout>>(app, user, 'get', '/workouts', {
      query: { from: '2026-10-01', to: '2027-01-31', limit: '1', cursor: page.nextCursor ?? '' },
    });
    expect(next.items.map((w) => w.id)).toEqual([old.id]);
    expect(next.nextCursor).toBeNull();
    await call(app, user, 'get', '/workouts', {
      query: { from: '2026-01-01', to: '2027-06-01' },
      status: 400,
    });
  });

  it('shows the last session, trend and weekly volume of an exercise', async () => {
    const user = await registerUser(app);
    const { exercise, heavy, volume } = await programSetup(user);
    const w1 = await startWorkout(user, {
      programDayId: heavy.id,
      localDate: '2026-12-07',
      startedAt: '2026-12-07T18:00:00Z',
    });
    const w2 = await startWorkout(user, {
      programDayId: volume.id,
      localDate: '2026-12-09',
      startedAt: '2026-12-09T18:00:00Z',
    });
    const w3 = await startWorkout(user, {
      programDayId: heavy.id,
      localDate: '2026-12-14',
      startedAt: '2026-12-14T18:00:00Z',
    });
    await addSet(user, w1.id, { exerciseId: exercise.id, setNumber: 1, reps: 5, weightLbs: 200 });
    await addSet(user, w1.id, { exerciseId: exercise.id, setNumber: 2, reps: 5, weightLbs: 210 });
    await addSet(user, w2.id, { exerciseId: exercise.id, setNumber: 1, reps: 10, weightLbs: 150 });
    await addSet(user, w3.id, { exerciseId: exercise.id, setNumber: 1, reps: 5, weightLbs: 215 });

    const last = await call<LastSessionResponse>(
      app,
      user,
      'get',
      `/exercises/${exercise.id}/last-session`,
      {
        query: { programDayId: heavy.id, excludeWorkoutId: w3.id },
      },
    );
    expect(last.session?.workoutId).toBe(w1.id);
    expect(last.session?.sets.map((s) => s.weightLbs)).toEqual([200, 210]);
    const latest = await call<LastSessionResponse>(
      app,
      user,
      'get',
      `/exercises/${exercise.id}/last-session`,
    );
    expect(latest.session?.workoutId).toBe(w3.id);

    const trend = await call<{ points: { localDate: string; weightLbs: number }[] }>(
      app,
      user,
      'get',
      `/exercises/${exercise.id}/trend`,
      { query: { from: '2026-12-01', to: '2026-12-31', programDayId: heavy.id } },
    );
    expect(trend.points.map((p) => [p.localDate, p.weightLbs])).toEqual([
      ['2026-12-07', 210],
      ['2026-12-14', 215],
    ]);

    const vol = await call<{ weeks: { weekStart: string; sets: number; volumeLbs: number }[] }>(
      app,
      user,
      'get',
      `/exercises/${exercise.id}/volume`,
      { query: { from: '2026-12-01', to: '2026-12-31' } },
    );
    expect(vol.weeks).toEqual([
      { weekStart: '2026-12-07', sets: 3, reps: 20, volumeLbs: 200 * 5 + 210 * 5 + 1500 },
      { weekStart: '2026-12-14', sets: 1, reps: 5, volumeLbs: 1075 },
    ]);
  });
});

describe('PR recalculation', () => {
  async function setup() {
    const user = await registerUser(app);
    const { exercise, heavy, volume } = await programSetup(user);
    const w1 = await startWorkout(user, {
      programDayId: heavy.id,
      localDate: '2026-12-07',
      startedAt: '2026-12-07T18:00:00Z',
    });
    const w2 = await startWorkout(user, {
      programDayId: volume.id,
      localDate: '2026-12-09',
      startedAt: '2026-12-09T18:00:00Z',
    });
    const s1 = await addSet(user, w1.id, {
      exerciseId: exercise.id,
      setNumber: 1,
      reps: 5,
      weightLbs: 200,
    });
    const s2 = await addSet(user, w1.id, {
      exerciseId: exercise.id,
      setNumber: 2,
      reps: 5,
      weightLbs: 225,
    });
    const s3 = await addSet(user, w2.id, {
      exerciseId: exercise.id,
      setNumber: 1,
      reps: 10,
      weightLbs: 150,
    });
    return { user, exercise, heavy, volume, s1, s2, s3 };
  }

  const summary = (records: PersonalRecord[]) =>
    records
      .map((r) => `${r.scope}:${r.programDayId ?? '-'}:${r.workoutSetId}:${r.estimated1rm}`)
      .sort();

  it('records PRs at both scopes when sets are added', async () => {
    const t = await setup();
    expect([t.s1.isPr, t.s2.isPr, t.s3.isPr]).toEqual([true, true, true]);
    expect(summary((await prs(t.user)).items)).toEqual(
      [
        `overall:-:${t.s2.id}:262.5`,
        `program_day:${t.heavy.id}:${t.s2.id}:262.5`,
        `program_day:${t.volume.id}:${t.s3.id}:200`,
      ].sort(),
    );
  });

  it('recalculates a PR from the remaining sets when the PR set is edited down', async () => {
    const t = await setup();
    const edited = await call<WorkoutSet>(app, t.user, 'patch', `/sets/${t.s2.id}`, {
      body: { weightLbs: 180 },
    });
    expect(edited).toMatchObject({ estimated1rm: 210, isPr: false });
    expect(summary((await prs(t.user)).items)).toEqual(
      [
        `overall:-:${t.s1.id}:233.33`,
        `program_day:${t.heavy.id}:${t.s1.id}:233.33`,
        `program_day:${t.volume.id}:${t.s3.id}:200`,
      ].sort(),
    );
  });

  it('makes an edited set the PR when it beats the record', async () => {
    const t = await setup();
    const edited = await call<WorkoutSet>(app, t.user, 'patch', `/sets/${t.s3.id}`, {
      body: { weightLbs: 200, reps: 10 },
    });
    expect(edited).toMatchObject({ estimated1rm: 266.67, isPr: true });
    const records = (await prs(t.user)).items;
    expect(records.find((r) => r.scope === 'overall')?.workoutSetId).toBe(t.s3.id);
  });

  it('recalculates on delete and removes a PR with no sets left', async () => {
    const t = await setup();
    await call(app, t.user, 'delete', `/sets/${t.s2.id}`);
    await call(app, t.user, 'delete', `/sets/${t.s3.id}`);
    expect(summary((await prs(t.user)).items)).toEqual(
      [`overall:-:${t.s1.id}:233.33`, `program_day:${t.heavy.id}:${t.s1.id}:233.33`].sort(),
    );
    await call(app, t.user, 'delete', `/sets/${t.s1.id}`);
    expect((await prs(t.user)).items).toEqual([]);
    await call(app, t.user, 'delete', `/sets/${t.s1.id}`, { status: 404 });
  });

  it('moves the PR when a set changes exercise', async () => {
    const t = await setup();
    const other = await createExercise(t.user, { ...bench, name: 'Incline' });
    await call(app, t.user, 'patch', `/sets/${t.s2.id}`, { body: { exerciseId: other.id } });
    const records = (await prs(t.user)).items;
    expect(
      records.find((r) => r.scope === 'overall' && r.exerciseId === t.exercise.id)?.workoutSetId,
    ).toBe(t.s1.id);
    expect(
      records.find((r) => r.scope === 'overall' && r.exerciseId === other.id)?.workoutSetId,
    ).toBe(t.s2.id);
  });
});

it('requires a token for training routes', async () => {
  await request(app).get('/prs').expect(401);
});
