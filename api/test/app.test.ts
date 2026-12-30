import { HealthResponseSchema } from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { ErrorBody } from '../src/errors.js';
import { ALLOWED_ORIGIN, captureStream, failingDb, makeApp } from './helpers.js';

describe('GET /health', () => {
  it('returns exactly {status: "ok"}', async () => {
    const res = await request(makeApp()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(HealthResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it('does not touch the database', async () => {
    await request(makeApp({ db: failingDb() }))
      .get('/health')
      .expect(200);
  });
});

describe('GET /ready', () => {
  it('returns 200 when the database answers', async () => {
    const res = await request(makeApp()).get('/ready').expect(200);
    expect(res.body).toEqual({ status: 'ready' });
  });

  it('returns 503 without leaking the database error', async () => {
    const res = await request(makeApp({ db: failingDb('password authentication failed') }))
      .get('/ready')
      .expect(503);
    expect(res.body).toEqual({ status: 'unavailable' });
    expect(res.text).not.toContain('password');
  });
});

describe('security headers', () => {
  it('sets helmet headers and hides x-powered-by', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('request IDs', () => {
  it('generates a UUID request id', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reuses a valid incoming request id', async () => {
    const id = '0193e8b4-7c1a-7d2e-9f00-123456789abc';
    const res = await request(makeApp()).get('/health').set('X-Request-Id', id);
    expect(res.headers['x-request-id']).toBe(id);
  });

  it('replaces a malformed incoming request id', async () => {
    const res = await request(makeApp())
      .get('/health')
      .set('X-Request-Id', 'not-a-uuid; drop table');
    expect(res.headers['x-request-id']).not.toBe('not-a-uuid; drop table');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('CORS', () => {
  it('allows an origin on the allowlist', async () => {
    const res = await request(makeApp()).get('/health').set('Origin', ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
  });

  it('sends no CORS headers to an origin not on the allowlist', async () => {
    const res = await request(makeApp()).get('/health').set('Origin', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight from an allowed origin', async () => {
    const res = await request(makeApp())
      .options('/health')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
  });
});

describe('JSON body parsing', () => {
  it('rejects bodies over 100kb with 413', async () => {
    const big = JSON.stringify({ data: 'x'.repeat(101 * 1024) });
    const res = await request(makeApp())
      .post('/health')
      .set('Content-Type', 'application/json')
      .send(big)
      .expect(413);
    expect((res.body as ErrorBody).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(makeApp())
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{"weight": ')
      .expect(400);
    expect((res.body as ErrorBody).error.code).toBe('INVALID_JSON');
  });
});

describe('unknown routes', () => {
  it('returns 404 with the standard error body', async () => {
    const res = await request(makeApp()).get('/nope').expect(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
});

describe('rate limiting', () => {
  it('returns 429 once the global limit is exceeded', async () => {
    const app = makeApp({ config: { rateLimit: { windowMs: 60_000, max: 2 } } });
    await request(app).get('/ready').expect(200);
    await request(app).get('/ready').expect(200);
    const res = await request(app).get('/ready').expect(429);
    expect(res.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
    expect(res.headers.ratelimit).toBeDefined();
  });

  it('never rate-limits the liveness probe', async () => {
    const app = makeApp({ config: { rateLimit: { windowMs: 60_000, max: 1 } } });
    for (let i = 0; i < 5; i++) {
      await request(app).get('/health').expect(200);
    }
  });
});

describe('log redaction', () => {
  it('never logs authorization, cookies or request bodies', async () => {
    const { stream, lines } = captureStream();
    const app = makeApp({ logStream: stream });
    await request(app)
      .post('/ready')
      .set('Authorization', 'Bearer super-secret-token')
      .set('Cookie', 'session=secret-cookie')
      .set('Content-Type', 'application/json')
      .send('{"bodyweight": 181.4, "note": "private-health-data"');

    const output = lines().join('\n');
    expect(output.length).toBeGreaterThan(0);
    expect(output).not.toContain('super-secret-token');
    expect(output).not.toContain('secret-cookie');
    expect(output).not.toContain('private-health-data');
    expect(output).toContain('[REDACTED]');
  });
});
