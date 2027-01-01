import type pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { USER_TABLES } from '../../src/account/user-tables.js';
import { DEMO_EMAIL, seedDemo } from '../../src/db/seed.js';
import { call, makeApiApp, PASSWORD, registerUser, type TestUser, useApi } from './api.js';

const { pool, app } = useApi();

interface ExportFile {
  format: string;
  version: number;
  exportedAt: string;
  user: Record<string, unknown>;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Every public table with a user_id column, from the live schema. */
async function schemaUserTables(db: pg.Pool): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1`,
  );
  return rows.map((r) => r.table_name);
}

/** Rows per user table for one user (plus the users row itself). */
async function rowCounts(db: pg.Pool, userId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of await schemaUserTables(db)) {
    // Identifiers from information_schema, quoted; the user id is a parameter.
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${pgIdent(table)} WHERE user_id = $1`,
      [userId],
    );
    counts.set(table, rows[0]?.n ?? 0);
  }
  const { rows } = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM users WHERE id = $1',
    [userId],
  );
  counts.set('users', rows[0]?.n ?? 0);
  return counts;
}

function pgIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected table name ${name}`);
  return `"${name}"`;
}

/** Gives the user at least one row in every user-owned table, through the API where it can. */
async function fillAllTables(user: TestUser): Promise<void> {
  const id = user.userId;
  await call(app, user, 'put', '/profile', {
    body: {
      birthYear: 1992,
      sex: 'female',
      heightInches: 65,
      weightLbs: 150,
      activityLevel: 'light',
    },
    status: 200,
  });
  const exercise = await call<{ id: string }>(app, user, 'post', '/exercises', {
    body: {
      name: 'Squat',
      equipmentType: 'barbell',
      movementPattern: 'bilateral',
      muscleGroup: 'quads',
    },
  });
  const program = await call<{ id: string }>(app, user, 'post', '/programs', {
    body: { name: 'Plan' },
  });
  const day = await call<{ id: string }>(app, user, 'post', `/programs/${program.id}/days`, {
    body: { name: 'Legs' },
  });
  await call(app, user, 'post', `/program-days/${day.id}/exercises`, {
    body: { exerciseId: exercise.id, targetSets: 3, repRangeMin: 5, repRangeMax: 8 },
  });
  const workout = await call<{ id: string }>(app, user, 'post', '/workouts', {
    body: { programDayId: day.id, localDate: '2026-12-14' },
  });
  // The first set of an exercise is a PR, so this also writes personal_records.
  await call(app, user, 'post', `/workouts/${workout.id}/sets`, {
    body: { exerciseId: exercise.id, setNumber: 1, reps: 5, weightLbs: 185 },
  });
  await call(app, user, 'post', '/food-logs', {
    body: { localDate: '2026-12-14', mealName: 'Lunch', calories: 600 },
  });
  await call(app, user, 'post', '/water', { body: { localDate: '2026-12-14', amountOz: 16 } });
  await call(app, user, 'post', '/body-weight', {
    body: { localDate: '2026-12-14', weightLbs: 150 },
  });

  // Tables without REST routes yet.
  await pool.query(
    `INSERT INTO sleep_logs (user_id, local_date, sleep_start, sleep_end, duration_minutes, source)
     VALUES ($1, '2026-12-14', '2026-12-14T06:00:00Z', '2026-12-14T13:00:00Z', 420, 'manual')`,
    [id],
  );
  await pool.query(
    `INSERT INTO recovery_scores (user_id, local_date, score, inputs) VALUES ($1, '2026-12-14', 80, '{}')`,
    [id],
  );
  await pool.query(
    `INSERT INTO progression_recommendations (user_id, exercise_id, program_day_id, for_date,
       recommended_weight_lbs, recommended_reps_min, recommended_reps_max, source, reason)
     VALUES ($1, $2, $3, '2026-12-16', 190, 5, 8, 'rules', 'Add 5 lb')`,
    [id, exercise.id, day.id],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO coach_conversations (user_id, title) VALUES ($1, 'Chat') RETURNING id`,
    [id],
  );
  const conversation = rows[0]?.id;
  const message = await pool.query<{ id: string }>(
    `INSERT INTO coach_messages (user_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'hi')
     RETURNING id`,
    [id, conversation],
  );
  await pool.query(
    `INSERT INTO coach_tool_calls (user_id, conversation_id, message_id, tool_name, arguments)
     VALUES ($1, $2, $3, 'get_prs', '{}')`,
    [id, conversation, message.rows[0]?.id],
  );
  await pool.query(
    `INSERT INTO coach_proposals (user_id, conversation_id, program_id, proposal) VALUES ($1, $2, $3, '{}')`,
    [id, conversation, program.id],
  );
  await pool.query(
    `INSERT INTO usage_counters (user_id, counter, local_date, count) VALUES ($1, 'ai_request', '2026-12-14', 3)`,
    [id],
  );
  await pool.query(`INSERT INTO nightly_job_runs (user_id, local_date) VALUES ($1, '2026-12-14')`, [
    id,
  ]);
}

async function downloadExport(user: TestUser, target = app): Promise<ExportFile> {
  const res = await request(target)
    .get('/me/export')
    .set(user.auth)
    .buffer(true)
    .parse((response, done) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('end', () => {
        done(null, text);
      });
    });
  expect(res.status, String(res.body)).toBe(200);
  expect(res.headers['content-type']).toMatch(/^application\/json/);
  expect(res.headers['content-disposition']).toMatch(
    /^attachment; filename="overload-export-\d{4}-\d{2}-\d{2}\.json"$/,
  );
  expect(res.headers['cache-control']).toBe('no-store');
  return JSON.parse(res.body as string) as ExportFile;
}

describe('user table registry', () => {
  it('lists every table with a user_id column, so export and delete cover new tables', async () => {
    expect(USER_TABLES.map((t) => t.name).sort()).toEqual(await schemaUserTables(pool));
  });
});

describe('GET /me/export', () => {
  it("contains every row the caller owns and none of anyone else's, without secrets", async () => {
    const caller = await registerUser(app);
    const other = await registerUser(app);
    await fillAllTables(caller);
    await fillAllTables(other);
    // The fixture really covers every table, so the checks below cover them too.
    for (const [table, n] of await rowCounts(pool, caller.userId)) {
      expect(n, table).toBeGreaterThan(0);
    }

    const file = await downloadExport(caller);
    // Counted after the download: the export's own quota row is part of the snapshot.
    const counts = await rowCounts(pool, caller.userId);
    expect(file).toMatchObject({ format: 'overload-export', version: 1 });
    expect(file.user).toMatchObject({ id: caller.userId, email: caller.email });
    expect(file.user).not.toHaveProperty('password_hash');

    expect(Object.keys(file.tables).sort()).toEqual(USER_TABLES.map((t) => t.name).sort());
    for (const [table, rows] of Object.entries(file.tables)) {
      expect(rows, table).toHaveLength(counts.get(table) ?? -1);
      for (const row of rows) {
        expect(row.user_id, table).toBe(caller.userId);
        expect(row, table).not.toHaveProperty('field_timestamps');
      }
    }
    for (const row of file.tables.refresh_tokens ?? [])
      expect(row).not.toHaveProperty('token_hash');

    const text = JSON.stringify(file);
    expect(text).not.toContain(other.userId);
    expect(text).not.toContain(other.email);
    expect(text).not.toContain('$argon2id$');
  });

  it('pages through large tables (the seeded demo user) without losing or repeating rows', async () => {
    const password = 'test-only-demo-password';
    await seedDemo(pool, { password });
    const login = await request(app).post('/auth/login').send({ email: DEMO_EMAIL, password });
    expect(login.status).toBe(200);
    const body = login.body as { accessToken: string; userId: string };
    const demo = {
      ...(body as unknown as TestUser),
      email: DEMO_EMAIL,
      auth: { Authorization: `Bearer ${body.accessToken}` },
    };

    const file = await downloadExport(demo);
    const counts = await rowCounts(pool, body.userId);
    expect(counts.get('workout_sets')).toBeGreaterThan(500);
    for (const [table, rows] of Object.entries(file.tables)) {
      expect(rows, table).toHaveLength(counts.get(table) ?? -1);
      const ids = rows.map((r) => r.id).filter((v) => v !== undefined);
      expect(new Set(ids).size, table).toBe(ids.length);
    }
    await pool.query('DELETE FROM users WHERE id = $1', [body.userId]).catch(() => undefined);
  });

  it('is limited per day', async () => {
    const limited = makeApiApp(pool, { exportDailyLimit: 2 });
    const user = await registerUser(limited);
    await downloadExport(user, limited);
    await downloadExport(user, limited);
    const res = await request(limited).get('/me/export').set(user.auth);
    expect(res.status).toBe(429);
    expect((res.body as { error: { code: string } }).error.code).toBe('DAILY_LIMIT_REACHED');
  });
});

describe('DELETE /me', () => {
  it('refuses a wrong password and changes nothing', async () => {
    const user = await registerUser(app);
    await fillAllTables(user);
    const before = await rowCounts(pool, user.userId);
    const res = await request(app)
      .delete('/me')
      .set(user.auth)
      .send({ password: 'wrong password!' });
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('INVALID_PASSWORD');
    expect(await rowCounts(pool, user.userId)).toEqual(before);
    await request(app).delete('/me').set(user.auth).send({}).expect(400);
  });

  it('hard-deletes every row of the user, revokes all tokens, and leaves other users alone', async () => {
    const user = await registerUser(app);
    const other = await registerUser(app);
    await fillAllTables(user);
    await fillAllTables(other);
    // A second session, to check every refresh token family is revoked.
    const second = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD });
    expect(second.status).toBe(200);
    const otherBefore = await rowCounts(pool, other.userId);

    await request(app).delete('/me').set(user.auth).send({ password: PASSWORD }).expect(204);

    const after = await rowCounts(pool, user.userId);
    for (const [table, n] of after) expect(n, table).toBe(0);
    expect(await rowCounts(pool, other.userId)).toEqual(otherBefore);

    // Access tokens stop working immediately, refresh tokens are gone, the login is gone.
    await request(app).get('/profile').set(user.auth).expect(401);
    for (const refreshToken of [
      user.refreshToken,
      (second.body as { refreshToken: string }).refreshToken,
    ]) {
      await request(app).post('/auth/refresh').send({ refreshToken }).expect(401);
    }
    await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(401);
    await call(app, other, 'get', '/profile');
  });

  it('is rate limited per user', async () => {
    const user = await registerUser(app);
    for (let i = 0; i < 5; i++) {
      await request(app)
        .delete('/me')
        .set(user.auth)
        .send({ password: 'wrong password!' })
        .expect(403);
    }
    await request(app).delete('/me').set(user.auth).send({ password: PASSWORD }).expect(429);
  });
});
