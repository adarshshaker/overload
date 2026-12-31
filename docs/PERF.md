# Performance

## Sync push and pull

Measured by `api/test/integration/sync-perf.int.test.ts`, which runs in CI with every integration
run. It fails if the p95 of a 500-change push goes over 3 seconds, a deliberately loose ceiling
for slow CI runners. The numbers below are what we track.

**Workload:** an offline backlog of 2,000 changes: 10 exercises, 40 workouts and 1,950 sets.
`POST /sync/push` takes at most 500 changes, so the backlog goes in 4 pushes, and sets in later
pushes reference workouts from earlier ones. Each push validates ownership and references, merges
per field, bulk-writes, and recomputes PR flags and personal records in one transaction. The test
runs 5 rounds with a fresh user each time (20 pushes), replays every batch (the idempotent path),
then pulls everything back 1,000 rows at a time.

To reproduce:

```sh
cd api
SYNC_PERF_REPORT=perf.json npx vitest run --config vitest.integration.config.ts test/integration/sync-perf.int.test.ts
```

### Results

Recorded 2026-12-31 (including unique-conflict resolution) on an Apple M5 Pro (18 cores). Postgres 16 with pgvector ran in Docker
(Testcontainers). Supertest called the API in-process, so there is no network hop.

| Measure                                  |    p95 |
| ---------------------------------------- | -----: |
| One push of 500 new changes              |  28 ms |
| One push of 500 new changes (p50)        |  23 ms |
| All 2,000 changes (4 pushes, p95 x 4)    | 111 ms |
| Replay of a 500-change push (no changes) |  10 ms |
| One pull page of 1,000 rows              |  16 ms |

### Why it's fast, and what to keep that way

- One `SELECT ... FOR UPDATE` per table loads every row a batch touches. Inserts and updates are
  one statement per table each, through `jsonb_populate_recordset`. A batch costs a fixed number
  of round trips per table touched, not one per change.
- Only rows that actually change are written, so a replay is read-only.
- PRs are recomputed once per batch, for the affected exercises only, on
  `workout_sets_user_exercise_day_idx`.
- Pull reads each table on `(user_id, sync_version)`.
- Every statement has a 5-second `statement_timeout`, and the pool size comes from `DB_POOL_MAX`.
