import { writeFileSync } from 'node:fs';

import { SYNC_PUSH_MAX_CHANGES, type SyncChange } from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from '../../src/ids.js';
import { registerUser, type TestUser, useApi } from './api.js';

const { app } = useApi();

const TOTAL_CHANGES = 2_000;
const ROUNDS = 5;
/** Generous ceiling for a slow CI runner; the numbers we track are in docs/PERF.md. */
const P95_BUDGET_MS = 3_000;

function stamped(fields: Record<string, unknown>, time: string) {
  return { fields, fieldTimestamps: Object.fromEntries(Object.keys(fields).map((k) => [k, time])) };
}

/**
 * A realistic offline backlog: 10 exercises, 40 workouts, and sets filling the rest, in pushes
 * of 500 (the maximum). Sets in later pushes reference workouts from earlier ones.
 */
function backlog(): SyncChange[][] {
  const t = new Date().toISOString();
  const exercises = Array.from({ length: 10 }, () => uuidv7());
  const workouts = Array.from({ length: 40 }, () => uuidv7());
  const changes: SyncChange[] = [
    ...exercises.map((id, i): SyncChange => ({
      op: 'upsert',
      table: 'exercises',
      id,
      ...stamped(
        {
          name: `Exercise ${i}`,
          equipmentType: 'barbell',
          movementPattern: 'bilateral',
          muscleGroup: 'chest',
        },
        t,
      ),
    })),
    ...workouts.map((id, i): SyncChange => {
      const day = String(1 + (i % 28)).padStart(2, '0');
      return {
        op: 'upsert',
        table: 'workouts',
        id,
        ...stamped({ localDate: `2026-11-${day}`, startedAt: `2026-11-${day}T18:00:00.000Z` }, t),
      };
    }),
  ];
  let n = 0;
  while (changes.length < TOTAL_CHANGES) {
    changes.push({
      op: 'upsert',
      table: 'workout_sets',
      id: uuidv7(),
      ...stamped(
        {
          workoutId: workouts[n % workouts.length],
          exerciseId: exercises[n % exercises.length],
          setNumber: 1 + (Math.floor(n / workouts.length) % 100),
          reps: 1 + (n % 12),
          weightLbs: 95 + (n % 40) * 5,
        },
        t,
      ),
    });
    n += 1;
  }
  const batches: SyncChange[][] = [];
  for (let i = 0; i < changes.length; i += SYNC_PUSH_MAX_CHANGES) {
    batches.push(changes.slice(i, i + SYNC_PUSH_MAX_CHANGES));
  }
  return batches;
}

async function timedPush(user: TestUser, changes: SyncChange[]): Promise<number> {
  const start = performance.now();
  const res = await request(app).post('/sync/push').set(user.auth).send({ changes });
  const elapsed = performance.now() - start;
  expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(200);
  return elapsed;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((x, y) => x - y);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

describe('sync performance', () => {
  it('rejects a single push of 2,000 changes (the limit is 500)', async () => {
    const user = await registerUser(app);
    const res = await request(app)
      .post('/sync/push')
      .set(user.auth)
      .send({ changes: backlog().flat() });
    expect(res.status).toBe(400);
  });

  it('applies 2,000 changes in 500-change pushes within budget', async () => {
    const fresh: number[] = [];
    const replay: number[] = [];
    const pulls: number[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await registerUser(app);
      const batches = backlog();
      for (const batch of batches) fresh.push(await timedPush(user, batch));
      for (const batch of batches) replay.push(await timedPush(user, batch));

      let since = 0;
      let rows = 0;
      for (;;) {
        const start = performance.now();
        const res = await request(app)
          .get('/sync/pull')
          .query({ since, limit: 1000 })
          .set(user.auth)
          .expect(200);
        pulls.push(performance.now() - start);
        rows += (res.body as { changes: unknown[] }).changes.length;
        since = (res.body as { nextSince: number }).nextSince;
        if (!(res.body as { hasMore: boolean }).hasMore) break;
      }
      // 2,000 pushed rows plus the personal records they produced.
      expect(rows).toBeGreaterThanOrEqual(TOTAL_CHANGES);
    }

    const report = {
      batches: fresh.length,
      changesPerBatch: SYNC_PUSH_MAX_CHANGES,
      pushP50Ms: Math.round(percentile(fresh, 50)),
      pushP95Ms: Math.round(percentile(fresh, 95)),
      replayP95Ms: Math.round(percentile(replay, 95)),
      pull1000P95Ms: Math.round(percentile(pulls, 95)),
      total2000P95Ms: Math.round(percentile(fresh, 95) * (TOTAL_CHANGES / SYNC_PUSH_MAX_CHANGES)),
    };
    process.stdout.write(`sync perf: ${JSON.stringify(report)}\n`);
    const reportPath = process.env.SYNC_PERF_REPORT;
    if (reportPath) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by the developer running the benchmark.
      writeFileSync(reportPath, JSON.stringify(report, null, 2));
    }

    expect(report.pushP95Ms).toBeLessThan(P95_BUDGET_MS);
    expect(report.replayP95Ms).toBeLessThan(P95_BUDGET_MS);
  });
});
