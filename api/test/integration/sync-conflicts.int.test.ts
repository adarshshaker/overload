import type {
  SyncChange,
  SyncPulledChange,
  SyncPullResponse,
  SyncPushResponse,
} from '@overload/shared';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from '../../src/ids.js';
import {
  type ActivityLevel,
  ageFromBirthYear,
  maintenanceCalories,
} from '../../src/nutrition/maintenance.js';
import { call, registerEmptyUser, type TestUser, useApi } from './api.js';

const { app, pool } = useApi();

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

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

type Row = SyncPulledChange['row'] & { deletedAt: string | null };

/** One device of the user: pushes its own changes and keeps a local copy built from pulls. */
class Device {
  since = 0;
  readonly rows = new Map<string, { table: string; row: Row }>();

  constructor(readonly user: TestUser) {}

  async push(changes: SyncChange[]): Promise<SyncPushResponse> {
    return call<SyncPushResponse>(app, this.user, 'post', '/sync/push', {
      body: { changes },
      status: 200,
    });
  }

  async pull(): Promise<void> {
    for (;;) {
      const res = await call<SyncPullResponse>(app, this.user, 'get', '/sync/pull', {
        query: { since: String(this.since), limit: '1000' },
      });
      for (const change of res.changes) this.rows.set(change.row.id, change);
      this.since = res.nextSince;
      if (!res.hasMore) return;
    }
  }

  /** Live rows of a table, as plain objects without sync metadata. */
  live(table: string): Record<string, unknown>[] {
    return [...this.rows.values()]
      .filter((entry) => entry.table === table && entry.row.deletedAt === null)
      .map((entry) => entry.row as unknown as Record<string, unknown>)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
}

/** Both devices pull and must hold exactly the same rows as a fresh full pull. */
async function expectConverged(a: Device, b: Device): Promise<void> {
  await a.pull();
  await b.pull();
  const fresh = new Device(a.user);
  await fresh.pull();
  const snapshot = (d: Device) => [...d.rows.entries()].sort(([x], [y]) => x.localeCompare(y));
  expect(snapshot(a)).toEqual(snapshot(fresh));
  expect(snapshot(b)).toEqual(snapshot(fresh));
}

async function twoDevices() {
  // Empty account: the equipment cases must not clash with the default barbell.
  const user = await registerEmptyUser(app, pool);
  const a = new Device(user);
  const b = new Device(user);
  await a.pull();
  await b.pull();
  return { a, b };
}

const exercise = (name: string) => ({
  name,
  equipmentType: 'barbell',
  movementPattern: 'bilateral',
  muscleGroup: 'chest',
});

describe('sync: unique conflicts never block a push', () => {
  describe('exercise names: keep both, rename the later one', () => {
    it('renames a same-name exercise created offline on another device', async () => {
      const { a, b } = await twoDevices();
      const idA = uuidv7();
      const idB = uuidv7();
      await a.push([upsert('exercises', idA, exercise('Bench Press'), at(10))]);
      // B created its exercise earlier, offline, but pushes later: B's is "the later one".
      const res = await b.push([upsert('exercises', idB, exercise('bench press'), at(5))]);
      expect(res.results[0]?.status).toBe('applied');

      await expectConverged(a, b);
      expect(a.live('exercises').map((e) => [e.id, e.name])).toEqual(
        [
          [idA, 'Bench Press'],
          [idB, 'bench press (2)'],
        ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
      );

      // Replays don't undo the rename or churn sync versions.
      const replay = await b.push([upsert('exercises', idB, exercise('bench press'), at(5))]);
      expect(replay.results[0]?.status).toBe('unchanged');
      const replayA = await a.push([upsert('exercises', idA, exercise('Bench Press'), at(10))]);
      expect(replayA.results[0]?.status).toBe('unchanged');
    });

    it('numbers several clashes in one batch and skips names already taken', async () => {
      const { a, b } = await twoDevices();
      await a.push([upsert('exercises', uuidv7(), exercise('Squat (2)'), at(1))]);
      const ids = [uuidv7(), uuidv7(), uuidv7()];
      await b.push(ids.map((id) => upsert('exercises', id, exercise('Squat'), at(2))));
      await expectConverged(a, b);
      expect(
        b
          .live('exercises')
          .map((e) => e.name)
          .sort(),
      ).toEqual(['Squat', 'Squat (2)', 'Squat (3)', 'Squat (4)']);
    });

    it('renames an exercise renamed onto a taken name, and keeps 100 characters', async () => {
      const { a, b } = await twoDevices();
      const long = 'L'.repeat(100);
      const idA = uuidv7();
      const idB = uuidv7();
      await a.push([upsert('exercises', idA, exercise(long), at(1))]);
      await b.push([upsert('exercises', idB, exercise('Row'), at(1))]);
      await b.push([upsert('exercises', idB, { name: long }, at(2))]);
      await expectConverged(a, b);
      const renamed = b.live('exercises').find((e) => e.id === idB);
      expect(renamed?.name).toBe(`${'L'.repeat(96)} (2)`);
    });

    it('still answers 409 to an online create with a taken name', async () => {
      const { a } = await twoDevices();
      await a.push([upsert('exercises', uuidv7(), exercise('Deadlift'), at(1))]);
      await call(app, a.user, 'post', '/exercises', { body: exercise('Deadlift'), status: 409 });
    });
  });

  describe('one row per key: keep the most recently edited, soft-delete the other', () => {
    const cases: {
      table: SyncChange['table'];
      label: string;
      older: Record<string, unknown>;
      newer: Record<string, unknown>;
    }[] = [
      {
        table: 'body_weight_logs',
        label: 'weigh-ins on the same date',
        older: { localDate: '2026-12-01', weightLbs: 181 },
        newer: { localDate: '2026-12-01', weightLbs: 180.2 },
      },
      {
        table: 'sleep_logs',
        label: 'sleep logs with the same date and source',
        older: {
          localDate: '2026-12-01',
          sleepStart: at(-8 * 3_600_000),
          sleepEnd: at(0),
          durationMinutes: 480,
          source: 'manual',
        },
        newer: {
          localDate: '2026-12-01',
          sleepStart: at(-7 * 3_600_000),
          sleepEnd: at(0),
          durationMinutes: 420,
          source: 'manual',
        },
      },
      {
        table: 'user_equipment',
        label: 'equipment of the same type',
        older: { equipmentType: 'barbell', incrementsLbs: [45, 25, 10] },
        newer: { equipmentType: 'barbell', incrementsLbs: [45, 25, 10, 5, 2.5] },
      },
    ];

    for (const { table, label, older, newer } of cases) {
      describe(label, () => {
        it('newer edit pushed second replaces the older row', async () => {
          const { a, b } = await twoDevices();
          const oldId = uuidv7();
          const newId = uuidv7();
          await a.push([upsert(table, oldId, older, at(10))]);
          await b.push([upsert(table, newId, newer, at(20))]);
          await expectConverged(a, b);
          expect(a.live(table).map((r) => r.id)).toEqual([newId]);
          expect(a.rows.get(oldId)?.row.deletedAt).not.toBeNull();
        });

        it('older edit pushed second is stored soft-deleted', async () => {
          const { a, b } = await twoDevices();
          const oldId = uuidv7();
          const newId = uuidv7();
          await b.push([upsert(table, newId, newer, at(20))]);
          const res = await a.push([upsert(table, oldId, older, at(10))]);
          expect(res.results[0]?.status).toBe('applied');
          await expectConverged(a, b);
          expect(b.live(table).map((r) => r.id)).toEqual([newId]);
          expect(b.rows.get(oldId)?.row.deletedAt).not.toBeNull();
          // Replaying the losing push changes nothing.
          const replay = await a.push([upsert(table, oldId, older, at(10))]);
          expect(replay.results[0]?.status).toBe('unchanged');
        });

        it('two clashing rows in one batch keep only the newer', async () => {
          const { a, b } = await twoDevices();
          const oldId = uuidv7();
          const newId = uuidv7();
          await a.push([upsert(table, newId, newer, at(20)), upsert(table, oldId, older, at(10))]);
          await expectConverged(a, b);
          expect(b.live(table).map((r) => r.id)).toEqual([newId]);
        });
      });
    }

    it('moving a weigh-in onto a taken date keeps the more recently edited one', async () => {
      const { a, b } = await twoDevices();
      const first = uuidv7();
      const second = uuidv7();
      await a.push([
        upsert('body_weight_logs', first, { localDate: '2026-12-01', weightLbs: 181 }, at(1)),
      ]);
      await b.push([
        upsert('body_weight_logs', second, { localDate: '2026-12-02', weightLbs: 180 }, at(2)),
      ]);
      // A corrects its weigh-in onto Dec 2 at t=30: the most recent edit.
      await a.push([upsert('body_weight_logs', first, { localDate: '2026-12-02' }, at(30))]);
      await expectConverged(a, b);
      expect(a.live('body_weight_logs').map((r) => [r.id, r.localDate])).toEqual([
        [first, '2026-12-02'],
      ]);
    });

    it('does not touch rows with a different key', async () => {
      const { a, b } = await twoDevices();
      await a.push([
        upsert('sleep_logs', uuidv7(), { ...cases[1]?.older, source: 'healthkit' }, at(1)),
      ]);
      await b.push([upsert('sleep_logs', uuidv7(), cases[1]?.newer ?? {}, at(2))]);
      await expectConverged(a, b);
      expect(a.live('sleep_logs')).toHaveLength(2);
    });
  });

  describe('rows trading unique keys within one batch (checked at commit)', () => {
    /** Each device creates one row; then device A swaps their keys in a single push. */
    async function swap(
      table: SyncChange['table'],
      first: Record<string, unknown>,
      second: Record<string, unknown>,
      key: string,
    ) {
      const { a, b } = await twoDevices();
      const idA = uuidv7();
      const idB = uuidv7();
      await a.push([upsert(table, idA, first, at(1))]);
      await b.push([upsert(table, idB, second, at(2))]);
      await a.pull();
      await b.pull();

      const keyOf = (fields: Record<string, unknown>) => new Map(Object.entries(fields)).get(key);
      const res = await a.push([
        upsert(table, idA, { [key]: keyOf(second) }, at(30)),
        upsert(table, idB, { [key]: keyOf(first) }, at(30)),
      ]);
      expect(res.results.map((r) => r.status)).toEqual(['applied', 'applied']);
      await expectConverged(a, b);
      const rows = new Map(b.live(table).map((r) => [r.id, r]));
      expect(rows.size).toBe(2);
      return { a, b, rows, idA, idB };
    }

    it('swaps the dates of two weigh-ins', async () => {
      const { rows, idA, idB } = await swap(
        'body_weight_logs',
        { localDate: '2026-12-01', weightLbs: 181 },
        { localDate: '2026-12-02', weightLbs: 180 },
        'localDate',
      );
      expect(rows.get(idA)).toMatchObject({ localDate: '2026-12-02', weightLbs: 181 });
      expect(rows.get(idB)).toMatchObject({ localDate: '2026-12-01', weightLbs: 180 });
    });

    it('swaps the dates of two sleep logs from the same source', async () => {
      const night = (localDate: string, durationMinutes: number) => ({
        localDate,
        sleepStart: `${localDate}T00:00:00.000Z`,
        sleepEnd: `${localDate}T07:00:00.000Z`,
        durationMinutes,
        source: 'manual',
      });
      const { rows, idA, idB } = await swap(
        'sleep_logs',
        night('2026-12-01', 420),
        night('2026-12-02', 450),
        'localDate',
      );
      expect(rows.get(idA)).toMatchObject({ localDate: '2026-12-02', durationMinutes: 420 });
      expect(rows.get(idB)).toMatchObject({ localDate: '2026-12-01', durationMinutes: 450 });
    });

    it('swaps the names of two exercises without renaming either', async () => {
      const { a, rows, idA, idB } = await swap(
        'exercises',
        exercise('Bench Press'),
        exercise('Squat'),
        'name',
      );
      expect(rows.get(idA)?.name).toBe('Squat');
      expect(rows.get(idB)?.name).toBe('Bench Press');
      // Replaying the swap changes nothing.
      const replay = await a.push([
        upsert('exercises', idA, { name: 'Squat' }, at(30)),
        upsert('exercises', idB, { name: 'Bench Press' }, at(30)),
      ]);
      expect(replay.results.map((r) => r.status)).toEqual(['unchanged', 'unchanged']);
    });

    it('hands the active flag from one program to another in one batch', async () => {
      const { a, b } = await twoDevices();
      const p1 = uuidv7();
      const p2 = uuidv7();
      await a.push([
        upsert('programs', p1, { name: 'P1', isActive: true }, at(1)),
        upsert('programs', p2, { name: 'P2', isActive: false }, at(1)),
      ]);
      // Activation listed before the deactivation.
      await b.push([
        upsert('programs', p2, { isActive: true }, at(30)),
        upsert('programs', p1, { isActive: false }, at(30)),
      ]);
      await expectConverged(a, b);
      expect(Object.fromEntries(a.live('programs').map((p) => [p.id, p.isActive]))).toEqual({
        [p1]: false,
        [p2]: true,
      });
    });
  });

  describe('one active program: the most recent activation wins', () => {
    it('keeps the newer activation when the older one is pushed later', async () => {
      const { a, b } = await twoDevices();
      const p1 = uuidv7();
      const p2 = uuidv7();
      await a.push([upsert('programs', p1, { name: 'P1', isActive: true }, at(20))]);
      await b.push([upsert('programs', p2, { name: 'P2', isActive: true }, at(10))]);
      await expectConverged(a, b);
      expect(Object.fromEntries(a.live('programs').map((p) => [p.id, p.isActive]))).toEqual({
        [p1]: true,
        [p2]: false,
      });
      const replay = await b.push([upsert('programs', p2, { name: 'P2', isActive: true }, at(10))]);
      expect(replay.results[0]?.status).toBe('unchanged');
    });

    it('switches to the newer activation when it is pushed later', async () => {
      const { a, b } = await twoDevices();
      const p1 = uuidv7();
      const p2 = uuidv7();
      await a.push([upsert('programs', p1, { name: 'P1', isActive: true }, at(10))]);
      await b.push([upsert('programs', p2, { name: 'P2', isActive: true }, at(20))]);
      await expectConverged(a, b);
      expect(Object.fromEntries(a.live('programs').map((p) => [p.id, p.isActive]))).toEqual({
        [p1]: false,
        [p2]: true,
      });
    });

    it('resolves two activations in one batch', async () => {
      const { a, b } = await twoDevices();
      const p1 = uuidv7();
      const p2 = uuidv7();
      await a.push([
        upsert('programs', p2, { name: 'P2', isActive: true }, at(30)),
        upsert('programs', p1, { name: 'P1', isActive: true }, at(10)),
      ]);
      await expectConverged(a, b);
      expect(
        b
          .live('programs')
          .filter((p) => p.isActive)
          .map((p) => p.id),
      ).toEqual([p2]);
    });
  });

  describe('the profile: one row per user, merged per field across devices', () => {
    const profile = {
      birthYear: 1990,
      sex: 'male',
      heightInches: 70,
      weightLbs: 180,
      activityLevel: 'moderate',
    };
    const expectedMaintenance = (weightLbs: number, activityLevel: ActivityLevel) =>
      maintenanceCalories(
        {
          sex: 'male',
          weightLbs,
          heightInches: 70,
          ageYears: ageFromBirthYear(1990, new Date().toISOString().slice(0, 10)),
        },
        activityLevel,
      );
    const profileOf = (d: Device) => {
      const rows = d.live('user_profile');
      expect(rows).toHaveLength(1);
      return rows[0] ?? {};
    };

    it('merges offline edits from two devices and recomputes maintenance', async () => {
      const { a, b } = await twoDevices();
      const id = a.user.userId;
      await a.push([upsert('user_profile', id, profile, at(0))]);
      await a.pull();
      await b.pull();

      // Both offline: A edits weight and water goal; B edits the unit and, later, the water goal.
      await b.push([
        upsert('user_profile', id, { weightUnit: 'kg' }, at(3_000)),
        upsert('user_profile', id, { waterGoalOz: 100 }, at(4_000)),
      ]);
      const res = await a.push([
        upsert('user_profile', id, { weightLbs: 175, waterGoalOz: 80 }, at(2_000)),
      ]);
      expect(res.results[0]?.status).toBe('applied');

      await expectConverged(a, b);
      expect(profileOf(a)).toMatchObject({
        id,
        weightLbs: 175,
        weightUnit: 'kg',
        waterGoalOz: 100,
        weekStart: 'monday',
        maintenanceCalories: expectedMaintenance(175, 'moderate'),
        adaptiveMaintenanceCalories: null,
        healthDataAiConsent: false,
      });
      const online = await call<Record<string, unknown>>(app, a.user, 'get', '/profile');
      expect(online).toMatchObject({ weightLbs: 175, weightUnit: 'kg', waterGoalOz: 100 });
    });

    it('two devices creating the profile offline produce one row, merged per field', async () => {
      const { a, b } = await twoDevices();
      const id = a.user.userId;
      await a.push([upsert('user_profile', id, { ...profile, weekStart: 'sunday' }, at(1_000))]);
      await b.push([
        upsert(
          'user_profile',
          id,
          { ...profile, weightLbs: 190, activityLevel: 'active' },
          at(500),
        ),
      ]);
      await expectConverged(a, b);
      // A's create is newer for every field it sent; B's older values lose.
      expect(profileOf(b)).toMatchObject({
        weightLbs: 180,
        activityLevel: 'moderate',
        weekStart: 'sunday',
        maintenanceCalories: expectedMaintenance(180, 'moderate'),
      });
    });

    it('an online PUT /profile and an older offline edit: the newer write wins per field', async () => {
      const { a } = await twoDevices();
      const id = a.user.userId;
      await call(app, a.user, 'put', '/profile', { body: { ...profile, waterGoalOz: 90 } });
      // Stamped before the PUT (T0 is in the past): loses for weightLbs; weekStart is new.
      await a.push([upsert('user_profile', id, { weightLbs: 200, weekStart: 'sunday' }, at(0))]);
      await a.pull();
      expect(profileOf(a)).toMatchObject({ weightLbs: 180, waterGoalOz: 90, weekStart: 'sunday' });
    });

    it('health data AI consent changes only through PUT /profile; sync keeps it', async () => {
      const { a } = await twoDevices();
      const id = a.user.userId;
      await call(app, a.user, 'put', '/profile', {
        body: { ...profile, healthDataAiConsent: true },
      });
      await a.push([upsert('user_profile', id, { waterGoalOz: 70 }, new Date().toISOString())]);
      await a.pull();
      expect(profileOf(a)).toMatchObject({ waterGoalOz: 70, healthDataAiConsent: true });
    });

    it('rejects server-only fields, another id, deletes and an impossible age', async () => {
      const { a } = await twoDevices();
      const id = a.user.userId;
      await a.push([upsert('user_profile', id, profile, at(0))]);
      const rejected = async (change: SyncChange) =>
        call<{ error: { code: string } }>(app, a.user, 'post', '/sync/push', {
          body: { changes: [change] },
          status: 400,
        });
      for (const field of [
        { maintenanceCalories: 1500 },
        { adaptiveMaintenanceCalories: 1500 },
        { healthDataAiConsent: true },
      ]) {
        expect((await rejected(upsert('user_profile', id, field, at(1)))).error.code).toBe(
          'VALIDATION_ERROR',
        );
      }
      await rejected(upsert('user_profile', uuidv7(), profile, at(1)));
      await rejected({ op: 'delete', table: 'user_profile', id, timestamp: at(1) });
      await rejected(
        upsert('user_profile', id, { birthYear: new Date().getFullYear() - 5 }, at(1)),
      );

      await a.pull();
      expect(profileOf(a)).toMatchObject({
        ...profile,
        maintenanceCalories: expectedMaintenance(180, 'moderate'),
        healthDataAiConsent: false,
      });
    });
  });
});
