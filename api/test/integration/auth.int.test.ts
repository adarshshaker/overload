import { randomUUID } from 'node:crypto';

import {
  type AuthTokensResponse,
  AuthTokensResponseSchema,
  type ErrorResponse,
} from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { hashRefreshToken } from '../../src/auth/tokens.js';
import { makeApiApp, PASSWORD, registerUser, useApi } from './api.js';

const { app, pool } = useApi();

const tokens = (res: { body: unknown }) => res.body as AuthTokensResponse;
const errorOf = (res: { body: unknown }) => (res.body as ErrorResponse).error;

/** Moves every rotation of the user's tokens more than 30 seconds into the past. */
async function endGraceWindow(userId: string) {
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at = revoked_at - interval '31 seconds'
     WHERE user_id = $1 AND revoked_at IS NOT NULL`,
    [userId],
  );
}

async function liveTokens(userId: string): Promise<number> {
  const { rows } = await pool.query<{ live: number }>(
    'SELECT count(*)::int AS live FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  return rows[0]?.live ?? 0;
}

function refresh(refreshToken: string) {
  return request(app).post('/auth/refresh').send({ refreshToken });
}

describe('POST /auth/register', () => {
  it('creates the account, stores an argon2id hash and returns a token pair', async () => {
    const user = await registerUser(app, 'America/New_York');
    const { email: _email, auth: _auth, ...tokens } = user;
    expect(AuthTokensResponseSchema.safeParse(tokens).success).toBe(true);
    const { rows } = await pool.query<{ password_hash: string; time_zone: string }>(
      'SELECT password_hash, time_zone FROM users WHERE id = $1',
      [user.userId],
    );
    expect(rows[0]?.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(rows[0]?.time_zone).toBe('America/New_York');
    await request(app).get('/exercises').set(user.auth).expect(200);
  });

  it('enforces the 10-character minimum and rejects unknown fields', async () => {
    const email = `u-${randomUUID()}@overload.test`;
    await request(app).post('/auth/register').send({ email, password: '123456789' }).expect(400);
    await request(app)
      .post('/auth/register')
      .send({ email, password: PASSWORD, isAdmin: true })
      .expect(400);
  });

  it('rejects an unknown time zone and a duplicate email', async () => {
    const email = `u-${randomUUID()}@overload.test`;
    const bad = await request(app)
      .post('/auth/register')
      .send({ email, password: PASSWORD, timeZone: 'Mars/Olympus_Mons' })
      .expect(400);
    expect(errorOf(bad).issues).toEqual([{ path: 'body.timeZone', message: 'Unknown time zone' }]);
    await request(app).post('/auth/register').send({ email, password: PASSWORD }).expect(201);
    const dup = await request(app)
      .post('/auth/register')
      .send({ email: email.toUpperCase(), password: PASSWORD })
      .expect(409);
    expect(errorOf(dup).code).toBe('EMAIL_TAKEN');
  });
});

describe('POST /auth/login', () => {
  it('signs in with the right password', async () => {
    const user = await registerUser(app);
    const res = tokens(
      await request(app)
        .post('/auth/login')
        .send({ email: user.email, password: PASSWORD })
        .expect(200),
    );
    expect(res.userId).toBe(user.userId);
  });

  it('answers an unknown email and a wrong password identically', async () => {
    const user = await registerUser(app);
    const wrong = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: 'not the password' });
    const unknown = await request(app)
      .post('/auth/login')
      .send({ email: `nobody-${randomUUID()}@overload.test`, password: 'not the password' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    });
  });
});

describe('refresh token rotation', () => {
  it('stores only the SHA-256 hash of the token', async () => {
    const user = await registerUser(app);
    const { rows } = await pool.query<{ token_hash: Buffer }>(
      'SELECT token_hash FROM refresh_tokens WHERE user_id = $1',
      [user.userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.equals(hashRefreshToken(user.refreshToken))).toBe(true);
    expect(rows[0]?.token_hash.toString('utf8')).not.toContain(user.refreshToken);
  });

  it('rotates on every refresh, with a 30-day lifetime', async () => {
    const user = await registerUser(app);
    const first = tokens(await refresh(user.refreshToken).expect(200));
    expect(first.refreshToken).not.toBe(user.refreshToken);
    const days = (Date.parse(first.refreshTokenExpiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    const second = tokens(await refresh(first.refreshToken).expect(200));
    expect(second.userId).toBe(user.userId);
    await request(app)
      .get('/exercises')
      .set('Authorization', `Bearer ${second.accessToken}`)
      .expect(200);
  });

  it('revokes the whole family when a rotated token is reused', async () => {
    const user = await registerUser(app);
    const rotated = tokens(await refresh(user.refreshToken).expect(200));
    const next = tokens(await refresh(rotated.refreshToken).expect(200));
    await endGraceWindow(user.userId);

    // An attacker replays the original token after the grace window.
    const reuse = await refresh(user.refreshToken).expect(401);
    expect(errorOf(reuse).code).toBe('INVALID_REFRESH_TOKEN');

    // The legitimate client's newest token is dead too.
    await refresh(next.refreshToken).expect(401);
    expect(await liveTokens(user.userId)).toBe(0);
  });

  it('leaves other sessions (families) alone on reuse', async () => {
    const user = await registerUser(app);
    const other = tokens(
      await request(app)
        .post('/auth/login')
        .send({ email: user.email, password: PASSWORD })
        .expect(200),
    );
    await refresh(user.refreshToken).expect(200);
    await endGraceWindow(user.userId);
    await refresh(user.refreshToken).expect(401);
    await refresh(other.refreshToken).expect(200);
  });

  it('accepts a retry of a rotated token within 30 seconds, without revoking anything', async () => {
    const user = await registerUser(app);
    // The first response is "lost": the client retries with the same token.
    const lost = tokens(await refresh(user.refreshToken).expect(200));
    const retry = tokens(await refresh(user.refreshToken).expect(200));
    expect(retry.refreshToken).not.toBe(lost.refreshToken);
    expect(retry.userId).toBe(user.userId);
    // Both new tokens belong to the live family and keep working.
    await refresh(retry.refreshToken).expect(200);
    await refresh(lost.refreshToken).expect(200);
    const { rows } = await pool.query<{ families: number }>(
      'SELECT count(DISTINCT family_id)::int AS families FROM refresh_tokens WHERE user_id = $1',
      [user.userId],
    );
    expect(rows[0]?.families).toBe(1);
  });

  it('survives two simultaneous refreshes with the same token', async () => {
    const user = await registerUser(app);
    const [a, b] = await Promise.all([refresh(user.refreshToken), refresh(user.refreshToken)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await refresh(tokens(a).refreshToken).expect(200);
    await refresh(tokens(b).refreshToken).expect(200);
    expect(await liveTokens(user.userId)).toBe(2);
  });

  it('still revokes the family when the rotated token comes back after the window', async () => {
    const user = await registerUser(app);
    const rotated = tokens(await refresh(user.refreshToken).expect(200));
    await refresh(user.refreshToken).expect(200); // within the window: fine
    await endGraceWindow(user.userId);
    await refresh(user.refreshToken).expect(401);
    await refresh(rotated.refreshToken).expect(401);
    expect(await liveTokens(user.userId)).toBe(0);
  });

  it('gives no grace after logout', async () => {
    const user = await registerUser(app);
    const rotated = tokens(await refresh(user.refreshToken).expect(200));
    await request(app)
      .post('/auth/logout')
      .send({ refreshToken: rotated.refreshToken })
      .expect(204);
    // Within 30 seconds of rotation, but the family is gone.
    await refresh(user.refreshToken).expect(401);
    expect(await liveTokens(user.userId)).toBe(0);
  });

  it('rejects unknown, malformed and expired tokens', async () => {
    await refresh('A'.repeat(43)).expect(401);
    await refresh('short').expect(400);
    const user = await registerUser(app);
    await pool.query(
      `UPDATE refresh_tokens SET created_at = now() - interval '31 days',
         expires_at = now() - interval '1 day' WHERE user_id = $1`,
      [user.userId],
    );
    await refresh(user.refreshToken).expect(401);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the session and always answers 204', async () => {
    const user = await registerUser(app);
    const rotated = tokens(await refresh(user.refreshToken).expect(200));
    await request(app)
      .post('/auth/logout')
      .send({ refreshToken: rotated.refreshToken })
      .expect(204);
    await refresh(rotated.refreshToken).expect(401);
    await request(app)
      .post('/auth/logout')
      .send({ refreshToken: 'B'.repeat(43) })
      .expect(204);
  });
});

describe('auth rate limits', () => {
  it('locks out an email after repeated failures, the same way for unknown emails', async () => {
    const limited = makeApiApp(pool, {
      authRateLimit: { windowMs: 60_000, ipMax: 1_000, emailMax: 3 },
    });
    const user = await registerUser(limited);
    const unknown = `nobody-${randomUUID()}@overload.test`;
    for (const email of [user.email, unknown]) {
      for (let i = 0; i < 3; i += 1) {
        await request(limited)
          .post('/auth/login')
          .send({ email, password: 'wrong password' })
          .expect(401);
      }
    }
    const known = await request(limited)
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(429);
    const missing = await request(limited)
      .post('/auth/login')
      .send({ email: unknown, password: PASSWORD })
      .expect(429);
    expect(known.body).toEqual(missing.body);
    // Case and whitespace don't get around the lock.
    await request(limited)
      .post('/auth/login')
      .send({ email: user.email.toUpperCase(), password: PASSWORD })
      .expect(429);
    // Another email from the same IP is unaffected.
    const fresh = await registerUser(limited);
    await request(limited)
      .post('/auth/login')
      .send({ email: fresh.email, password: PASSWORD })
      .expect(200);
  });

  it('limits auth requests per IP', async () => {
    const limited = makeApiApp(pool, {
      authRateLimit: { windowMs: 60_000, ipMax: 3, emailMax: 1_000 },
    });
    for (let i = 0; i < 3; i += 1) {
      await request(limited)
        .post('/auth/refresh')
        .send({ refreshToken: 'C'.repeat(43) })
        .expect(401);
    }
    await request(limited)
      .post('/auth/refresh')
      .send({ refreshToken: 'C'.repeat(43) })
      .expect(429);
  });
});
