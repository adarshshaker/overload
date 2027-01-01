import { describe, expect, it } from 'vitest';

import { CALORIES_MISMATCH, caloriesFromMacros, checkMacros } from './plausibility.js';

describe('caloriesFromMacros', () => {
  it('uses 4/4/9 kcal per gram', () => {
    // 10 x 4 + 20 x 4 + 5 x 9 = 40 + 80 + 45 = 165
    expect(caloriesFromMacros({ proteinG: 10, carbsG: 20, fatG: 5 })).toBe(165);
  });
});

describe('checkMacros', () => {
  const clean = { ok: true, warnings: [] };
  const flagged = { ok: true, warnings: [CALORIES_MISMATCH] };

  it('accepts a label whose calories match the macros, with no warning', () => {
    // Greek yogurt: 15 p, 6 c, 0 f -> 84 computed, label 90.
    expect(checkMacros({ calories: 90, proteinG: 15, carbsG: 6, fatG: 0 }, 170)).toEqual(clean);
  });

  it('accepts typical label rounding and some fiber (within 25%) with no warning', () => {
    // High-fiber cereal: 5 p, 30 c (10 fiber), 2 f -> 158 computed, label 130: 18% off.
    expect(checkMacros({ calories: 130, proteinG: 5, carbsG: 30, fatG: 2 })).toEqual(clean);
  });

  it('accepts near-zero foods where rounding dominates', () => {
    // Diet soda: 0 kcal, 0 g; a sweetener packet: 0 kcal, 1 g carbs (4 computed).
    expect(checkMacros({ calories: 0, proteinG: 0, carbsG: 0, fatG: 0 })).toEqual(clean);
    expect(checkMacros({ calories: 0, proteinG: 0, carbsG: 1, fatG: 0 })).toEqual(clean);
  });

  it('flags, but accepts, a high-fiber protein bar whose label misses 4/4/9', () => {
    // 60 g bar: 170 kcal, 20 p, 24 c (13 fiber, 8 allulose), 7 f.
    // 4 x 20 + 4 x 24 + 9 x 7 = 80 + 96 + 63 = 239 computed: 69 kcal (29%) over the label,
    // because fiber and allulose carry far less than 4 kcal/g. The label is right.
    expect(checkMacros({ calories: 170, proteinG: 20, carbsG: 24, fatG: 7 }, 60)).toEqual(flagged);
  });

  it('flags calories far from 4/4/9 instead of rejecting them', () => {
    // 100 kcal vs 50 x 4 + 50 x 4 + 50 x 9 = 850 computed.
    expect(checkMacros({ calories: 100, proteinG: 50, carbsG: 50, fatG: 50 })).toEqual(flagged);
    // 900 kcal vs 165 computed.
    expect(checkMacros({ calories: 900, proteinG: 10, carbsG: 20, fatG: 5 })).toEqual(flagged);
  });

  it('flags just past the tolerance and not just inside it', () => {
    // 25 p + 75 c = 400 computed; tolerance is 25% of max(calories, 400).
    // 520: off by 120, tolerance 130 -> clean. 540: off by 140, tolerance 135 -> flagged.
    const macros = { proteinG: 25, carbsG: 75, fatG: 0 };
    expect(checkMacros({ calories: 520, ...macros })).toEqual(clean);
    expect(checkMacros({ calories: 540, ...macros })).toEqual(flagged);
  });

  it('rejects negative, non-finite and huge values', () => {
    expect(checkMacros({ calories: -5, proteinG: 0, carbsG: 0, fatG: 0 }).ok).toBe(false);
    expect(checkMacros({ calories: 100, proteinG: -1, carbsG: 0, fatG: 0 }).ok).toBe(false);
    expect(checkMacros({ calories: Number.NaN, proteinG: 0, carbsG: 0, fatG: 0 }).ok).toBe(false);
    expect(checkMacros({ calories: 9000, proteinG: 500, carbsG: 500, fatG: 400 }).ok).toBe(false);
    expect(checkMacros({ calories: 2440, proteinG: 610, carbsG: 0, fatG: 0 }).ok).toBe(false);
  });

  it('rejects macros heavier than the serving', () => {
    // 30 g serving cannot hold 20 + 15 + 5 = 40 g of macros.
    expect(checkMacros({ calories: 185, proteinG: 20, carbsG: 15, fatG: 5 }, 30)).toEqual({
      ok: false,
      reason: 'Macros weigh more than the serving',
    });
    expect(checkMacros({ calories: 185, proteinG: 20, carbsG: 15, fatG: 5 }, 40)).toEqual(clean);
  });
});
