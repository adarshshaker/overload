import { describe, expect, it } from 'vitest';

import { ageFromBirthYear, maintenanceCalories, mifflinStJeor } from './maintenance.js';

// Each expected value was worked by hand: kg = lbs x 0.45359237, cm = in x 2.54,
// BMR = 10kg + 6.25cm - 5age (+5 male, -161 female), then x multiplier, rounded.
describe('mifflinStJeor', () => {
  it('male, 180 lb, 70 in, 30 y: 816.466 + 1111.25 - 150 + 5 = 1782.716', () => {
    expect(
      mifflinStJeor({ sex: 'male', weightLbs: 180, heightInches: 70, ageYears: 30 }),
    ).toBeCloseTo(1782.716, 3);
  });

  it('female, 140 lb, 64 in, 25 y: 635.029 + 1016 - 125 - 161 = 1365.029', () => {
    expect(
      mifflinStJeor({ sex: 'female', weightLbs: 140, heightInches: 64, ageYears: 25 }),
    ).toBeCloseTo(1365.029, 3);
  });

  it('differs between sexes by exactly 166 kcal for the same body', () => {
    const body = { weightLbs: 160, heightInches: 67, ageYears: 40 };
    expect(
      mifflinStJeor({ ...body, sex: 'male' }) - mifflinStJeor({ ...body, sex: 'female' }),
    ).toBeCloseTo(166, 9);
  });
});

describe('maintenanceCalories', () => {
  it.each([
    // sex, lbs, in, age, activity, BMR (hand), x multiplier = expected
    ['male', 180, 70, 30, 'moderate', 2763], // 1782.716 x 1.55 = 2763.21
    ['female', 140, 64, 25, 'sedentary', 1638], // 1365.029 x 1.2 = 1638.04
    ['female', 165, 66, 52, 'light', 1891], // 1375.177 x 1.375 = 1890.87
    ['male', 150, 68, 20, 'active', 2872], // 1664.889 x 1.725 = 2871.93
    ['male', 220, 74, 45, 'very_active', 3710], // 1952.653 x 1.9 = 3710.04
  ] as const)(
    '%s %d lb %d in %d y %s -> %d',
    (sex, weightLbs, heightInches, ageYears, activity, expected) => {
      expect(maintenanceCalories({ sex, weightLbs, heightInches, ageYears }, activity)).toBe(
        expected,
      );
    },
  );

  it('clamps extreme inputs to the column bounds', () => {
    // 50 lb, 36 in, 110 y, female: 226.8 + 571.5 - 550 - 161 = 87.3 x 1.2 = 105 -> 800.
    expect(
      maintenanceCalories(
        { sex: 'female', weightLbs: 50, heightInches: 36, ageYears: 110 },
        'sedentary',
      ),
    ).toBe(800);
  });
});

describe('ageFromBirthYear', () => {
  it('is the difference between the local year and the birth year', () => {
    expect(ageFromBirthYear(1990, '2026-12-31')).toBe(36);
    expect(ageFromBirthYear(1990, '2027-01-01')).toBe(37);
  });
});
