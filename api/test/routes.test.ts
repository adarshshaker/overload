import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createRoutes } from '../src/app.js';
import { makeApp, testConfig } from './helpers.js';

// Never connects: these tests stop at validation or authentication.
const pool = new pg.Pool();
const routes = createRoutes(testConfig(), pool);

describe('route registry', () => {
  it('requires authentication on every route except /auth/*', () => {
    for (const route of routes) {
      expect(route.auth, `${route.method} ${route.path}`).toBe(!route.path.startsWith('/auth/'));
    }
  });

  it('has no duplicate method + path', () => {
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('answers 401 without a token on every authenticated route', async () => {
    const app = makeApp();
    for (const route of routes.filter((r) => r.auth)) {
      const path = route.path.replace(/:id/g, '0190a000-0000-7000-8000-000000000000');
      const res = await request(app)[route.method](path);
      expect(res.status, `${route.method} ${route.path}`).toBe(401);
      expect(res.body).toEqual({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
    }
  });

  it('rejects a malformed or forged bearer token', async () => {
    const app = makeApp();
    for (const header of ['Bearer nope', 'Basic abc', 'Bearer a.b.c']) {
      await request(app).get('/exercises').set('Authorization', header).expect(401);
    }
  });
});
