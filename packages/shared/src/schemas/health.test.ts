import { describe, expect, it } from 'vitest';

import { HealthResponseSchema } from './health.js';

describe('HealthResponseSchema', () => {
  it('accepts a valid body', () => {
    expect(HealthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('rejects unknown fields', () => {
    const result = HealthResponseSchema.safeParse({ status: 'ok', version: '1.0.0' });
    expect(result.success).toBe(false);
  });

  it('rejects a wrong status value', () => {
    const result = HealthResponseSchema.safeParse({ status: 'down' });
    expect(result.success).toBe(false);
  });

  it('rejects a missing status', () => {
    expect(HealthResponseSchema.safeParse({}).success).toBe(false);
  });
});
