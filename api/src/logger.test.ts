import { describe, expect, it } from 'vitest';

import { captureStream } from '../test/helpers.js';
import { createLogger } from './logger.js';

describe('createLogger redaction', () => {
  it('censors credentials, bodies and body-parser error bodies', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ logLevel: 'info', nodeEnv: 'test' }, stream);

    logger.info(
      {
        req: {
          headers: { authorization: 'Bearer tkn-123', cookie: 'sid=abc', 'x-api-key': 'key-456' },
          body: { weightLbs: 185 },
        },
        res: { headers: { 'set-cookie': 'sid=def' }, body: { sleepHours: 7 } },
        err: { message: 'parse failed', body: '{"food":"secret"}' },
      },
      'request',
    );

    const [line] = lines();
    expect(line).toBeDefined();
    const entry = JSON.parse(line ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({
      req: {
        headers: { authorization: '[REDACTED]', cookie: '[REDACTED]', 'x-api-key': '[REDACTED]' },
        body: '[REDACTED]',
      },
      res: { headers: { 'set-cookie': '[REDACTED]' }, body: '[REDACTED]' },
      err: { message: 'parse failed', body: '[REDACTED]' },
    });
    for (const secret of [
      'tkn-123',
      'sid=abc',
      'key-456',
      '185',
      'sid=def',
      'sleepHours',
      'secret',
    ]) {
      expect(line).not.toContain(secret);
    }
  });
});
