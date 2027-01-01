/**
 * Maintenance calories: Mifflin-St Jeor basal metabolic rate times an activity multiplier.
 *
 *   BMR = 10 * kg + 6.25 * cm - 5 * age + s,   s = +5 (male) or -161 (female)
 *
 * Inputs are stored in lbs and inches and converted exactly here.
 */

export const KG_PER_LB = 0.45359237;
export const CM_PER_INCH = 2.54;

export const ACTIVITY_MULTIPLIERS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
} as const;

export type ActivityLevel = keyof typeof ACTIVITY_MULTIPLIERS;
export type Sex = 'male' | 'female';

/** The bounds of user_profile.maintenance_calories. */
export const MAINTENANCE_MIN = 800;
export const MAINTENANCE_MAX = 10_000;

export interface BodyStats {
  sex: Sex;
  weightLbs: number;
  heightInches: number;
  ageYears: number;
}

/** Basal metabolic rate in kcal/day, unrounded. */
export function mifflinStJeor({ sex, weightLbs, heightInches, ageYears }: BodyStats): number {
  const kg = weightLbs * KG_PER_LB;
  const cm = heightInches * CM_PER_INCH;
  return 10 * kg + 6.25 * cm - 5 * ageYears + (sex === 'male' ? 5 : -161);
}

/**
 * BMR times the activity multiplier, rounded to whole kcal and clamped to 800–10000 (the
 * column's bounds; only extreme inputs reach the floor).
 */
export function maintenanceCalories(stats: BodyStats, activity: ActivityLevel): number {
  // eslint-disable-next-line security/detect-object-injection -- activity is a validated enum key.
  const total = mifflinStJeor(stats) * ACTIVITY_MULTIPLIERS[activity];
  return Math.min(MAINTENANCE_MAX, Math.max(MAINTENANCE_MIN, Math.round(total)));
}

/**
 * Age from birth year alone (the profile stores no birthday): the year difference, as of the
 * user's local date. At most one year high before the birthday, about 5 kcal.
 */
export function ageFromBirthYear(birthYear: number, localDate: string): number {
  return Number(localDate.slice(0, 4)) - birthYear;
}
