import type { SyncPullResponse } from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { withUserTransaction } from '../../src/db.js';
import { uuidv7 } from '../../src/ids.js';
import { applyChanges } from '../../src/sync/engine.js';
import { fieldWrites, readSql } from '../../src/sync/store.js';
import { registerEmptyUser, registerUser, useApi } from './api.js';

const { app, pool } = useApi();

const exercise = (name: string) => ({
  name,
  equipmentType: 'barbell',
  movementPattern: 'bilateral',
  muscleGroup: 'chest',
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return {
    promise,
    resolve: () => {
      resolve();
    },
  };
}

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function versionOf(id: string): Promise<number> {
  const { rows } = await pool.query<{ sync_version: number }>(
    'SELECT sync_version FROM exercises WHERE id = $1',
    [id],
  );
  return rows[0]?.sync_version ?? -1;
}

/**
 * T1 takes the lower sync_version and commits last; T2 takes a higher one and commits first.
 * A pull between the two commits is exactly when a client could skip T1's row forever.
 */
describe('sync: overlapping transactions committing out of order', () => {
  it('a pull still receives both rows', async () => {
    const user = await registerEmptyUser(app, pool); // the pull must return exactly the two rows written here
    const lowId = uuidv7();
    const highId = uuidv7();
    const written = deferred();
    const release = deferred();

    // T1, through the real write path: holds the user's lock, gets the LOWER version, waits.
    const t1 = withUserTransaction(pool, user.userId, async (client) => {
      await applyChanges(
        client,
        user.userId,
        [
          {
            table: 'exercises',
            id: lowId,
            op: 'upsert',
            fields: fieldWrites('exercises', exercise('Low'), Date.now()),
            path: 'test',
          },
        ],
        Date.now(),
      );
      written.resolve();
      await release.promise;
    });
    await written.promise;

    // T2 gets a HIGHER version and commits FIRST. It deliberately skips the lock: the worst case.
    await pool.query(
      `INSERT INTO exercises (id, user_id, name, equipment_type, movement_pattern, muscle_group)
       VALUES ($1, $2, 'High', 'barbell', 'bilateral', 'chest')`,
      [highId, user.userId],
    );

    // Control: the pull query without the lock sees only T2, so the race is real.
    const naive = await pool.query<{ id: string }>(readSql('exercises').pull, [
      user.userId,
      0,
      100,
    ]);
    expect(naive.rows.map((r) => r.id)).toEqual([highId]);

    // The real pull must wait for T1 instead of answering with T2 alone.
    let settled = false;
    const pull = request(app)
      .get('/sync/pull')
      .set(user.auth)
      .then((res) => {
        settled = true;
        return res;
      });
    await pause(300);
    expect(settled).toBe(false);

    release.resolve();
    await t1;
    const res = await pull;
    expect(res.status).toBe(200);
    const body = res.body as SyncPullResponse;

    const low = await versionOf(lowId);
    const high = await versionOf(highId);
    expect(low).toBeLessThan(high);
    expect(body.changes.map((c) => c.row.id)).toEqual([lowId, highId]);
    expect(body.nextSince).toBe(high);
  });

  it('a second write for the same user waits for the first instead of interleaving', async () => {
    const user = await registerUser(app);
    const firstId = uuidv7();
    const written = deferred();
    const release = deferred();
    const t1 = withUserTransaction(pool, user.userId, async (client) => {
      await applyChanges(
        client,
        user.userId,
        [
          {
            table: 'exercises',
            id: firstId,
            op: 'upsert',
            fields: fieldWrites('exercises', exercise('First'), Date.now()),
            path: 'test',
          },
        ],
        Date.now(),
      );
      written.resolve();
      await release.promise;
    });
    await written.promise;

    let settled = false;
    const push = request(app)
      .post('/exercises')
      .set(user.auth)
      .send(exercise('Second'))
      .then((res) => {
        settled = true;
        return res;
      });
    await pause(300);
    expect(settled).toBe(false);

    release.resolve();
    await t1;
    const res = await push;
    expect(res.status).toBe(201);
    // Commit order matches version order.
    expect(await versionOf(firstId)).toBeLessThan(
      (res.body as { syncVersion: number }).syncVersion,
    );
  });
});
