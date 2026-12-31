import { describe, expect, it } from 'vitest';

import { COACH_PACKAGE } from './index.js';

describe('coach package', () => {
  it('exports its package name', () => {
    expect(COACH_PACKAGE).toBe('@overload/coach');
  });
});
