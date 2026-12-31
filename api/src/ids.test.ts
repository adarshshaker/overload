import { z } from 'zod';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from './ids.js';

describe('uuidv7', () => {
  it('produces valid, time-ordered v7 UUIDs', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(z.uuid({ version: 'v7' }).safeParse(a).success).toBe(true);
    expect(a < b).toBe(true);
    expect(a.slice(0, 13)).toBe('018bcfe5-6800');
  });
});
