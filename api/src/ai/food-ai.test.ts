import { describe, expect, it } from 'vitest';

import { AI_ESTIMATE_MARGIN } from '../config.js';
import { marginAboveMidpoint } from './food-ai.js';

describe('marginAboveMidpoint', () => {
  it('uses a 10% margin', () => {
    expect(AI_ESTIMATE_MARGIN).toBe(0.1);
  });

  it('logs the midpoint plus the margin for calories and every macro', () => {
    const low = { calories: 400, proteinG: 20, carbsG: 40, fatG: 10 };
    const high = { calories: 600, proteinG: 30, carbsG: 60, fatG: 20 };
    expect(marginAboveMidpoint(low, high)).toEqual({
      calories: 550,
      proteinG: 27.5,
      carbsG: 55,
      fatG: 16.5,
    });
  });

  it('rounds calories to whole numbers and macros to one decimal', () => {
    const low = { calories: 101, proteinG: 1.1, carbsG: 0, fatG: 0.3 };
    const high = { calories: 102, proteinG: 1.2, carbsG: 0, fatG: 0.4 };
    // 111.65 kcal, 1.265 p, 0 c, 0.385 f.
    expect(marginAboveMidpoint(low, high)).toEqual({
      calories: 112,
      proteinG: 1.3,
      carbsG: 0,
      fatG: 0.4,
    });
  });

  it('returns the value plus the margin when low and high are equal', () => {
    const same = { calories: 100, proteinG: 10, carbsG: 10, fatG: 0 };
    expect(marginAboveMidpoint(same, same)).toEqual({
      calories: 110,
      proteinG: 11,
      carbsG: 11,
      fatG: 0,
    });
  });
});
