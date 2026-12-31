import {
  type SyncChange,
  type SyncPullResponse,
  SyncPullResponseSchema,
  type SyncPushResponse,
} from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from '../../src/ids.js';
import { call, registerUser, type TestUser, useApi } from './api.js';

const { app, pool } = useApi();

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

function push(user: TestUser, changes: SyncChange[], status = 200) {
  return call<SyncPushResponse>(app, user, 'post', '/sync/push', { body: { changes }, status });
}

async function pullAll(user: TestUser, since = 0, limit = 1000) {
  const res = await call<SyncPullResponse>(app, user, 'get', '/sync/pull', {
    query: { since: String(since), limit: String(limit) },
  });
  expect(SyncPullResponseSchema.safeParse(res).success).toBe(true);
  return res;
}

function upsert(
  table: SyncChange['table'],
  id: string,
  fields: Record<string, unknown>,
  time: string,
): SyncChange {
  return {
    op: 'upsert',
    table,
    id,
    fields,
    fieldTimestamps: Object.fromEntries(Object.keys(fields).map((k) => [k, time])),
  };
}

const exerciseFields = {
  name: 'Bench Press',
  equipmentType: 'barbell',
  movementPattern: 'bilateral',
  muscleGroup: 'chest',
};

/** An offline session: exercise, program, day, workout and two sets, created in one batch. */
function offlineBatch() {
  const ids = {
    exercise: uuidv7(),
    program: uuidv7(),
    day: uuidv7(),
    workout: uuidv7(),
    set1: uuidv7(),
    set2: uuidv7(),
  };
  // Children listed before parents on purpose: the server orders by table.
  const changes: SyncChange[] = [
    upsert(
      'workout_sets',
      ids.set2,
      { workoutId: ids.workout, exerciseId: ids.exercise, setNumber: 2, reps: 5, weightLbs: 235 },
      at(5),
    ),
    upsert(
      'workout_sets',
      ids.set1,
      { workoutId: ids.workout, exerciseId: ids.exercise, setNumber: 1, reps: 5, weightLbs: 225 },
      at(4),
    ),
    upsert(
      'workouts',
      ids.workout,
      { programId: ids.program, programDayId: ids.day, localDate: '2026-12-01', startedAt: at(3) },
      at(3),
    ),
    upsert('program_days', ids.day, { programId: ids.program, name: 'Heavy', dayOrder: 1 }, at(2)),
    upsert('programs', ids.program, { name: 'Offline', isActive: true }, at(1)),
    upsert('exercises', ids.exercise, exerciseFields, at(0)),
  ];
  return { ids, changes };
}

async function maxSyncVersion(userId: string): Promise<number> {
  const { rows } = await pool.query<{ v: number | null }>(
    `SELECT max(v) AS v FROM (
       SELECT max(sync_version) AS v FROM exercises WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM programs WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM program_days WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM workouts WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM workout_sets WHERE user_id = $1
       UNION ALL SELECT max(sync_version) FROM personal_records WHERE user_id = $1) x`,
    [userId],
  );
  return rows[0]?.v ?? 0;
}

describe('POST /sync/push', () => {
  it('creates a whole offline session in one batch, parents and children in any order', async () => {
    const user = await registerUser(app);
    const { ids, changes } = offlineBatch();
    const res = await push(user, changes);
    expect(res.results.every((r) => r.status === 'applied')).toBe(true);

    const workout = await call<{
      sets: { id: string; programDayId: string; isPr: boolean; estimated1rm: number }[];
    }>(app, user, 'get', `/workouts/${ids.workout}`);
    // Server-derived: program day copied from the workout, 1RM and PRs computed.
    expect(workout.sets.map((s) => [s.id, s.programDayId, s.isPr, s.estimated1rm])).toEqual(
      [
        [ids.set1, ids.day, true, 262.5],
        [ids.set2, ids.day, true, 274.17],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    const pulled = await pullAll(user);
    const pr = pulled.changes.filter((c) => c.table === 'personal_records');
    expect(pr.map((c) => c.row)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'overall', workoutSetId: ids.set2 }),
        expect.objectContaining({
          scope: 'program_day',
          programDayId: ids.day,
          workoutSetId: ids.set2,
        }),
      ]),
    );
  });

  it('is idempotent: replaying a batch changes nothing', async () => {
    const user = await registerUser(app);
    const { changes } = offlineBatch();
    changes.push({
      op: 'delete',
      table: 'workout_sets',
      id: changes[0]?.id ?? '',
      timestamp: at(9),
    });
    await push(user, changes);
    const before = await maxSyncVersion(user.userId);
    const replay = await push(user, changes);
    expect(replay.results.map((r) => r.status)).toEqual(changes.map(() => 'unchanged'));
    expect(await maxSyncVersion(user.userId)).toBe(before);
    expect((await pullAll(user, before)).changes).toEqual([]);
  });

  it('resolves conflicts per field by client timestamp', async () => {
    const user = await registerUser(app);
    const id = uuidv7();
    await push(user, [upsert('exercises', id, { ...exerciseFields, notes: 'v0' }, at(0))]);

    // Phone renames at t=20; tablet edits notes at t=10 and renames at t=5 (older).
    await push(user, [upsert('exercises', id, { name: 'Phone name' }, at(20))]);
    const tablet = await push(user, [
      {
        op: 'upsert',
        table: 'exercises',
        id,
        fields: { name: 'Tablet name', notes: 'tablet notes' },
        fieldTimestamps: { name: at(5), notes: at(10) },
      },
    ]);
    expect(tablet.results[0]?.status).toBe('applied');

    let row = await call<{ name: string; notes: string }>(app, user, 'get', `/exercises/${id}`);
    expect(row).toMatchObject({ name: 'Phone name', notes: 'tablet notes' });

    // An older write to the same field is ignored entirely.
    const stale = await push(user, [upsert('exercises', id, { notes: 'stale' }, at(1))]);
    expect(stale.results[0]?.status).toBe('unchanged');

    // Equal client timestamps with a different value: the later receipt wins.
    await push(user, [upsert('exercises', id, { notes: 'second receipt' }, at(10))]);
    row = await call(app, user, 'get', `/exercises/${id}`);
    expect(row.notes).toBe('second receipt');

    const { rows } = await pool.query<{
      field_timestamps: Record<string, { c: number; r: number }>;
    }>('SELECT field_timestamps FROM exercises WHERE id = $1', [id]);
    expect(rows[0]?.field_timestamps.name?.c).toBe(T0 + 20);
    expect(rows[0]?.field_timestamps.notes?.c).toBe(T0 + 10);
  });

  it('clamps client timestamps from the future to the receive time', async () => {
    const user = await registerUser(app);
    const id = uuidv7();
    const future = new Date(Date.now() + 365 * 86_400_000).toISOString();
    await push(user, [upsert('exercises', id, exerciseFields, future)]);
    // A REST edit made after the push still wins.
    await call(app, user, 'patch', `/exercises/${id}`, { body: { name: 'Edited online' } });
    const row = await call<{ name: string }>(app, user, 'get', `/exercises/${id}`);
    expect(row.name).toBe('Edited online');
  });

  it('REST edits take part in last-write-wins', async () => {
    const user = await registerUser(app);
    const id = uuidv7();
    await push(user, [upsert('exercises', id, exerciseFields, at(0))]);
    await call(app, user, 'patch', `/exercises/${id}`, { body: { name: 'Online edit' } });
    // An offline edit made before the online one, pushed after it, loses.
    const res = await push(user, [upsert('exercises', id, { name: 'Offline edit' }, at(1))]);
    expect(res.results[0]?.status).toBe('unchanged');
  });

  it('rejects server-derived fields and unknown tables', async () => {
    const user = await registerUser(app);
    const { ids, changes } = offlineBatch();
    await push(user, changes);
    for (const fields of [{ estimated1rm: 500 }, { isPr: true }, { programDayId: ids.day }]) {
      await push(user, [upsert('workout_sets', ids.set1, fields, at(50))], 400);
    }
    await push(
      user,
      [
        {
          op: 'upsert',
          table: 'personal_records',
          id: uuidv7(),
          fields: { reps: 1 },
          fieldTimestamps: { reps: at(1) },
        } as unknown as SyncChange,
      ],
      400,
    );
    // fieldTimestamps must match fields exactly.
    await push(
      user,
      [
        {
          op: 'upsert',
          table: 'exercises',
          id: ids.exercise,
          fields: { notes: 'x' },
          fieldTimestamps: {},
        },
      ],
      400,
    );
  });

  it('rejects a new row without its required fields, and over 500 changes', async () => {
    const user = await registerUser(app);
    const res = await push(user, [upsert('exercises', uuidv7(), { name: 'No type' }, at(0))], 400);
    expect(JSON.stringify(res)).toContain('body.changes.0.fields.equipmentType');
    const many = Array.from({ length: 501 }, () =>
      upsert('water_logs', uuidv7(), { localDate: '2026-12-01', amountOz: 8 }, at(0)),
    );
    await push(user, many, 400);
  });

  it('keeps one active program when activations sync from two devices', async () => {
    const user = await registerUser(app);
    const a = uuidv7();
    const b = uuidv7();
    await push(user, [upsert('programs', a, { name: 'A', isActive: true }, at(10))]);
    await push(user, [upsert('programs', b, { name: 'B', isActive: true }, at(20))]);
    const list = await call<{ items: { id: string; isActive: boolean }[] }>(
      app,
      user,
      'get',
      '/programs',
    );
    expect(Object.fromEntries(list.items.map((p) => [p.id, p.isActive]))).toEqual({
      [a]: false,
      [b]: true,
    });
  });

  it('syncs the log tables too', async () => {
    const user = await registerUser(app);
    const res = await push(user, [
      upsert('body_weight_logs', uuidv7(), { localDate: '2026-12-01', weightLbs: 181.4 }, at(0)),
      upsert('water_logs', uuidv7(), { localDate: '2026-12-01', amountOz: 16 }, at(0)),
      upsert(
        'food_logs',
        uuidv7(),
        {
          localDate: '2026-12-01',
          mealName: 'Lunch',
          calories: 650,
          proteinG: 45.5,
          source: 'manual',
        },
        at(0),
      ),
      upsert(
        'sleep_logs',
        uuidv7(),
        {
          localDate: '2026-12-01',
          sleepStart: at(-8 * 3600_000),
          sleepEnd: at(0),
          durationMinutes: 480,
          source: 'manual',
        },
        at(0),
      ),
      upsert(
        'user_equipment',
        uuidv7(),
        { equipmentType: 'barbell', incrementsLbs: [45, 25, 10, 5, 2.5] },
        at(0),
      ),
    ]);
    expect(res.results.every((r) => r.status === 'applied')).toBe(true);
    const pulled = await pullAll(user);
    expect(new Set(pulled.changes.map((c) => c.table))).toEqual(
      new Set(['body_weight_logs', 'water_logs', 'food_logs', 'sleep_logs', 'user_equipment']),
    );
    const food = pulled.changes.find((c) => c.table === 'food_logs')?.row;
    expect(food).toMatchObject({ proteinG: 45.5, carbsG: 0, fatG: 0 });
  });
});

describe('GET /sync/pull', () => {
  it('compresses large responses', async () => {
    const user = await registerUser(app);
    await push(user, offlineBatch().changes);
    const res = await request(app)
      .get('/sync/pull')
      .set(user.auth)
      .set('Accept-Encoding', 'gzip')
      .expect(200);
    expect(res.headers['content-encoding']).toBe('gzip');
  });

  it('returns changes in sync_version order, paginated with nextSince', async () => {
    const user = await registerUser(app);
    await push(user, offlineBatch().changes);
    const all = await pullAll(user);
    expect(all.hasMore).toBe(false);
    const versions = all.changes.map((c) => c.row.syncVersion);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));

    const collected: number[] = [];
    let since = 0;
    for (;;) {
      const page = await pullAll(user, since, 2);
      collected.push(...page.changes.map((c) => c.row.syncVersion));
      since = page.nextSince;
      if (!page.hasMore) break;
    }
    expect(collected).toEqual(versions);
    expect((await pullAll(user, since)).changes).toEqual([]);
  });

  it('propagates soft deletes, cascades and recalculated PRs', async () => {
    const user = await registerUser(app);
    const { ids, changes } = offlineBatch();
    await push(user, changes);
    const { nextSince } = await pullAll(user);

    await push(user, [
      { op: 'delete', table: 'workout_sets', id: ids.set2, timestamp: at(100) },
      { op: 'delete', table: 'programs', id: ids.program, timestamp: at(100) },
    ]);
    const delta = await pullAll(user, nextSince);
    const byTable = (table: string) =>
      delta.changes.filter((c) => c.table === table).map((c) => c.row);

    expect(byTable('workout_sets')).toEqual([
      expect.objectContaining({ id: ids.set2, deletedAt: expect.any(String) as unknown }),
    ]);
    expect(byTable('programs')).toEqual([
      expect.objectContaining({ id: ids.program, deletedAt: expect.any(String) as unknown }),
    ]);
    expect(byTable('program_days')).toEqual([
      expect.objectContaining({ id: ids.day, deletedAt: expect.any(String) as unknown }),
    ]);
    // The PR moved back to set 1.
    expect(
      byTable('personal_records').every((r) => 'workoutSetId' in r && r.workoutSetId === ids.set1),
    ).toBe(true);
    expect(byTable('personal_records').length).toBeGreaterThan(0);

    // A delete of a row the server never saw is ignored.
    const ignored = await push(user, [
      { op: 'delete', table: 'exercises', id: uuidv7(), timestamp: at(1) },
    ]);
    expect(ignored.results[0]?.status).toBe('ignored');
  });
});
