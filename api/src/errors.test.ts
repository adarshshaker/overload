import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { Config } from './config.js';
import { AppError, createErrorHandler, type ErrorBody, notFoundHandler } from './errors.js';
import { createHttpLogger, createLogger } from './logger.js';

function appThatThrows(nodeEnv: Config['nodeEnv'], handler: RequestHandler) {
  const app = express();
  app.use(createHttpLogger(createLogger({ logLevel: 'silent', nodeEnv })));
  app.get('/route', handler);
  app.use(notFoundHandler);
  app.use(createErrorHandler({ nodeEnv }));
  return app;
}

describe('createErrorHandler', () => {
  it('never sends a stack trace or internal message in production', async () => {
    const app = appThatThrows('production', () => {
      throw new Error('db password is hunter2');
    });
    const res = await request(app).get('/route').expect(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    expect(res.text).not.toContain('hunter2');
  });

  it('handles rejected async handlers (Express 5) the same way', async () => {
    const app = appThatThrows('production', async () => {
      await Promise.resolve();
      throw new Error('async secret');
    });
    const res = await request(app).get('/route').expect(500);
    expect(res.text).not.toContain('async secret');
  });

  it('does not expose the message of a thrown non-Error value', async () => {
    const app = appThatThrows('production', () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- testing non-Error throws
      throw 'raw string secret';
    });
    const res = await request(app).get('/route').expect(500);
    expect(res.text).not.toContain('raw string secret');
  });

  it('includes the stack outside production', async () => {
    const app = appThatThrows('development', () => {
      throw new Error('kaboom');
    });
    const res = await request(app).get('/route').expect(500);
    expect((res.body as ErrorBody).error.stack).toContain('kaboom');
  });

  it('passes AppError status, code and message through', async () => {
    const app = appThatThrows('production', () => {
      throw new AppError(418, 'TEAPOT', 'I am a teapot');
    });
    const res = await request(app).get('/route').expect(418);
    expect(res.body).toEqual({ error: { code: 'TEAPOT', message: 'I am a teapot' } });
  });

  it('maps other client errors to a generic 4xx without their message', async () => {
    const app = appThatThrows('production', () => {
      throw Object.assign(new Error('internal detail'), { status: 415 });
    });
    const res = await request(app).get('/route').expect(415);
    expect(res.body).toEqual({ error: { code: 'BAD_REQUEST', message: 'Bad request' } });
  });
});
