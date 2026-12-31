/**
 * Sanity checks on macros read from a label or estimated by a model, at two levels:
 *
 * - Impossible values (negative or non-finite numbers, absurd totals, macros that weigh more than
 *   the serving) mean "don't trust this": the caller rejects the result and the user enters it.
 * - Calories that don't match 4/4/9 times the macros are only a warning. Valid labels miss it:
 *   fiber is counted in carbohydrate at about 2 kcal/g instead of 4, sugar alcohols and allulose
 *   at 0-2.4 kcal/g, and labels round. The values are returned with a flag so the app can ask
 *   the user to double-check them.
 */

export interface Macros {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

/** Per-serving ceilings. Generous: a whole large pizza is about 2500 kcal. */
export const MAX_CALORIES = 5_000;
export const MAX_MACRO_G = 500;

/**
 * Calories match the macros when they differ from 4p + 4c + 9f by at most this fraction of the
 * larger of the two, or by ABSOLUTE_SLACK kcal, whichever is more.
 */
export const RELATIVE_TOLERANCE = 0.25;
export const ABSOLUTE_SLACK = 20;

/** Warning codes returned with a result that is possible but worth a second look. */
export const CALORIES_MISMATCH = 'calories_macros_mismatch';
export type MacroWarning = typeof CALORIES_MISMATCH;

export function caloriesFromMacros({ proteinG, carbsG, fatG }: Omit<Macros, 'calories'>): number {
  return 4 * proteinG + 4 * carbsG + 9 * fatG;
}

export type PlausibilityResult =
  { ok: true; warnings: MacroWarning[] } | { ok: false; reason: string };

/** True when calories are within tolerance of 4/4/9 times the macros. */
export function caloriesMatchMacros(macros: Macros): boolean {
  const computed = caloriesFromMacros(macros);
  const tolerance = Math.max(
    ABSOLUTE_SLACK,
    RELATIVE_TOLERANCE * Math.max(macros.calories, computed),
  );
  return Math.abs(macros.calories - computed) <= tolerance;
}

export function checkMacros(macros: Macros, servingGrams?: number | null): PlausibilityResult {
  const { calories, proteinG, carbsG, fatG } = macros;
  for (const [name, value] of Object.entries(macros)) {
    if (!Number.isFinite(value) || value < 0)
      return { ok: false, reason: `${name} is not a valid amount` };
  }
  if (calories > MAX_CALORIES) return { ok: false, reason: 'Calories are implausibly high' };
  if (proteinG > MAX_MACRO_G || carbsG > MAX_MACRO_G || fatG > MAX_MACRO_G) {
    return { ok: false, reason: 'A macro is implausibly high' };
  }
  if (servingGrams !== undefined && servingGrams !== null && servingGrams > 0) {
    // Macros are part of the food's mass. 1 g of slack for rounding on tiny servings.
    if (proteinG + carbsG + fatG > servingGrams * 1.02 + 1) {
      return { ok: false, reason: 'Macros weigh more than the serving' };
    }
  }
  return { ok: true, warnings: caloriesMatchMacros(macros) ? [] : [CALORIES_MISMATCH] };
}
