import { z } from 'zod';

import { PASSWORD_MAX_LENGTH, TimeZoneSchema } from './auth.js';
import {
  checkRange,
  ClientIdSchema,
  DateRangeShape,
  DateTimeSchema,
  LocalDateSchema,
  nonEmpty,
  PageQueryShape,
  pageSchema,
  RowMetaShape,
} from './common.js';
import {
  BodyWeightLogFieldsShape,
  BodyWeightLogSchema,
  FoodLogFieldsShape,
  FoodLogSchema,
  UserEquipmentFieldsShape,
  UserEquipmentSchema,
  WaterLogFieldsShape,
  WaterLogSchema,
} from './logs.js';

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export const SexSchema = z.enum(['male', 'female']);
export const ActivityLevelSchema = z.enum([
  'sedentary',
  'light',
  'moderate',
  'active',
  'very_active',
]);
export const WeekStartSchema = z.enum([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

const oneDecimal = (min: number, max: number) => z.number().min(min).max(max).multipleOf(0.1);

/**
 * The profile fields a client may write, online (PUT /profile) or offline (sync push of the
 * user_profile row). maintenanceCalories and adaptiveMaintenanceCalories are computed by the
 * server; healthDataAiConsent changes only through PUT /profile, never through sync.
 */
export const UserProfileFieldsShape = {
  /** The server also requires an age of 13 to 120 as of the user's local date. */
  birthYear: z.number().int().min(1900).max(2100),
  sex: SexSchema,
  heightInches: oneDecimal(36, 108),
  weightLbs: oneDecimal(50, 1000),
  activityLevel: ActivityLevelSchema,
  /** Display unit only: every weight in the API is lbs. */
  weightUnit: z.enum(['lbs', 'kg']),
  waterGoalOz: z.number().int().min(1).max(512),
  weekStart: WeekStartSchema,
};

/**
 * The user_profile row as GET /sync/pull returns it. Its id is always the user's id, so every
 * device writes the same row and edits merge per field.
 */
export const UserProfileRowSchema = z.strictObject({
  ...RowMetaShape,
  ...UserProfileFieldsShape,
  maintenanceCalories: z.number().int(),
  adaptiveMaintenanceCalories: z.number().int().nullable(),
  healthDataAiConsent: z.boolean(),
});
export type UserProfileRow = z.infer<typeof UserProfileRowSchema>;

/**
 * PUT /profile. The body measurements and activity level are required on every call; the
 * preferences are optional and keep their current value (or the default) when left out.
 */
export const UpdateProfileRequestSchema = z.strictObject({
  birthYear: UserProfileFieldsShape.birthYear,
  sex: UserProfileFieldsShape.sex,
  heightInches: UserProfileFieldsShape.heightInches,
  weightLbs: UserProfileFieldsShape.weightLbs,
  activityLevel: UserProfileFieldsShape.activityLevel,
  weightUnit: UserProfileFieldsShape.weightUnit.optional(),
  waterGoalOz: UserProfileFieldsShape.waterGoalOz.optional(),
  weekStart: UserProfileFieldsShape.weekStart.optional(),
  /** Consent to use sleep and recovery data with AI. Only this endpoint can change it. */
  healthDataAiConsent: z.boolean().optional(),
  timeZone: TimeZoneSchema.optional(),
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

export const ProfileSchema = z.strictObject({
  birthYear: z.number().int(),
  sex: SexSchema,
  heightInches: z.number(),
  weightLbs: z.number(),
  activityLevel: ActivityLevelSchema,
  /** Display unit only: every weight in the API is lbs. */
  weightUnit: z.enum(['lbs', 'kg']),
  waterGoalOz: z.number().int(),
  weekStart: WeekStartSchema,
  healthDataAiConsent: z.boolean(),
  timeZone: z.string(),
  /** Mifflin-St Jeor times the activity multiplier, recomputed on every update. */
  maintenanceCalories: z.number().int(),
  /** Set later from weight and intake trends; used instead of the formula when present. */
  adaptiveMaintenanceCalories: z.number().int().nullable(),
  updatedAt: DateTimeSchema,
});
export type Profile = z.infer<typeof ProfileSchema>;

// ---------------------------------------------------------------------------
// Equipment
// ---------------------------------------------------------------------------

export const CreateEquipmentRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  ...UserEquipmentFieldsShape,
});
export type CreateEquipmentRequest = z.infer<typeof CreateEquipmentRequestSchema>;

export const UpdateEquipmentRequestSchema = nonEmpty(
  z.strictObject(UserEquipmentFieldsShape).partial(),
);
export type UpdateEquipmentRequest = z.infer<typeof UpdateEquipmentRequestSchema>;

export const EquipmentPageSchema = pageSchema(UserEquipmentSchema);

// ---------------------------------------------------------------------------
// Body weight and water
// ---------------------------------------------------------------------------

export const DateRangePageQuerySchema = z
  .strictObject({ ...DateRangeShape, ...PageQueryShape })
  .superRefine(checkRange);
export type DateRangePageQuery = z.infer<typeof DateRangePageQuerySchema>;

export const SummaryQuerySchema = z
  .strictObject({
    ...DateRangeShape,
    /** day: one bucket per date. week: one per Monday-start week overlapping the range. */
    period: z.enum(['day', 'week']).default('day'),
  })
  .superRefine(checkRange);
export type SummaryQuery = z.infer<typeof SummaryQuerySchema>;

export const CreateBodyWeightLogRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  localDate: BodyWeightLogFieldsShape.localDate,
  weightLbs: BodyWeightLogFieldsShape.weightLbs,
  notes: BodyWeightLogFieldsShape.notes.optional(),
});
export type CreateBodyWeightLogRequest = z.infer<typeof CreateBodyWeightLogRequestSchema>;

export const UpdateBodyWeightLogRequestSchema = nonEmpty(
  z.strictObject(BodyWeightLogFieldsShape).partial(),
);
export type UpdateBodyWeightLogRequest = z.infer<typeof UpdateBodyWeightLogRequestSchema>;

export const BodyWeightLogPageSchema = pageSchema(BodyWeightLogSchema);

export const BodyWeightSummarySchema = z.strictObject({
  period: z.enum(['day', 'week']),
  from: LocalDateSchema,
  to: LocalDateSchema,
  buckets: z.array(
    z.strictObject({
      /** The date (day) or the Monday that starts the week (week). */
      start: LocalDateSchema,
      end: LocalDateSchema,
      /** Weigh-ins in the bucket. Days without one are left out of day summaries. */
      count: z.number().int(),
      averageLbs: z.number(),
      minLbs: z.number(),
      maxLbs: z.number(),
      /**
       * day: mean of the weigh-ins in the 7 days ending on this date (smooths water weight).
       * week: change in averageLbs from the previous week in the range, null for the first.
       */
      trendLbs: z.number().nullable(),
    }),
  ),
});
export type BodyWeightSummary = z.infer<typeof BodyWeightSummarySchema>;

export const CreateWaterLogRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  ...WaterLogFieldsShape,
});
export type CreateWaterLogRequest = z.infer<typeof CreateWaterLogRequestSchema>;

export const UpdateWaterLogRequestSchema = nonEmpty(z.strictObject(WaterLogFieldsShape).partial());
export type UpdateWaterLogRequest = z.infer<typeof UpdateWaterLogRequestSchema>;

export const WaterLogPageSchema = pageSchema(WaterLogSchema);

export const WaterSummarySchema = z.strictObject({
  period: z.enum(['day', 'week']),
  from: LocalDateSchema,
  to: LocalDateSchema,
  goalOz: z.number().int(),
  buckets: z.array(
    z.strictObject({
      start: LocalDateSchema,
      end: LocalDateSchema,
      /** Days of the bucket inside the range (1 for day buckets; up to 7 for weeks). */
      days: z.number().int(),
      totalOz: z.number(),
      averagePerDayOz: z.number(),
      daysGoalMet: z.number().int(),
    }),
  ),
});
export type WaterSummary = z.infer<typeof WaterSummarySchema>;

// ---------------------------------------------------------------------------
// Food logs and nutrition
// ---------------------------------------------------------------------------

/** Sources a client may set on a REST create. AI estimates are created by POST /food/estimate. */
/**
 * POST /food-logs. Entries from POST /food/estimate are saved here after the user confirms,
 * with source ai_estimate and the returned aiNotes; aiNotes is only accepted for that source.
 */
export const CreateFoodLogRequestSchema = z
  .strictObject({
    id: ClientIdSchema.optional(),
    localDate: FoodLogFieldsShape.localDate,
    mealName: FoodLogFieldsShape.mealName,
    calories: FoodLogFieldsShape.calories,
    proteinG: FoodLogFieldsShape.proteinG.optional(),
    carbsG: FoodLogFieldsShape.carbsG.optional(),
    fatG: FoodLogFieldsShape.fatG.optional(),
    source: z.enum(['manual', 'label_photo', 'barcode', 'ai_estimate']).default('manual'),
    barcode: FoodLogFieldsShape.barcode.optional(),
    servingDescription: FoodLogFieldsShape.servingDescription.optional(),
    aiNotes: FoodLogFieldsShape.aiNotes.optional(),
  })
  .refine((body) => body.source !== 'barcode' || typeof body.barcode === 'string', {
    error: 'barcode is required when source is barcode',
    path: ['barcode'],
  })
  .refine((body) => body.aiNotes == null || body.source === 'ai_estimate', {
    error: 'aiNotes is only accepted when source is ai_estimate',
    path: ['aiNotes'],
  });
export type CreateFoodLogRequest = z.infer<typeof CreateFoodLogRequestSchema>;

export const UpdateFoodLogRequestSchema = nonEmpty(
  z
    .strictObject({
      localDate: FoodLogFieldsShape.localDate,
      mealName: FoodLogFieldsShape.mealName,
      calories: FoodLogFieldsShape.calories,
      proteinG: FoodLogFieldsShape.proteinG,
      carbsG: FoodLogFieldsShape.carbsG,
      fatG: FoodLogFieldsShape.fatG,
      servingDescription: FoodLogFieldsShape.servingDescription,
    })
    .partial(),
);
export type UpdateFoodLogRequest = z.infer<typeof UpdateFoodLogRequestSchema>;

export const FoodLogPageSchema = pageSchema(FoodLogSchema);

export const MacroTotalsSchema = z.strictObject({
  calories: z.number().int(),
  proteinG: z.number(),
  carbsG: z.number(),
  fatG: z.number(),
});
export type MacroTotals = z.infer<typeof MacroTotalsSchema>;

export const NutritionDailyQuerySchema = z.strictObject({ date: LocalDateSchema });

/** The most entries one day returns. Real days have a few dozen at most. */
export const DAILY_ENTRY_LIMIT = 500;

export const NutritionDailySchema = z.strictObject({
  date: LocalDateSchema,
  totals: MacroTotalsSchema,
  /** Adaptive maintenance when known, else the formula. Null without a profile. */
  maintenanceCalories: z.number().int().nullable(),
  entryCount: z.number().int(),
  /** Oldest first. At most 500 (entryCount says if there were more). */
  entries: z.array(FoodLogSchema),
});
export type NutritionDaily = z.infer<typeof NutritionDailySchema>;

export const WeeklyDeficitQuerySchema = z.strictObject({
  /** Any date in the week. Defaults to today in the user's time zone. */
  weekOf: LocalDateSchema.optional(),
});

export const WeeklyDeficitSchema = z.strictObject({
  /** The Monday that starts the week. */
  weekStart: LocalDateSchema,
  /** The last day counted: Sunday for a past week, today for the current one. */
  asOf: LocalDateSchema,
  daysElapsed: z.number().int(),
  maintenancePerDay: z.number().int(),
  maintenanceSource: z.enum(['adaptive', 'formula']),
  intake: z.number().int(),
  /** Maintenance x days elapsed - intake. Positive = deficit, negative = surplus. */
  deficit: z.number().int(),
  days: z.array(
    z.strictObject({
      localDate: LocalDateSchema,
      dayNumber: z.number().int(),
      intake: z.number().int(),
      cumulativeIntake: z.number().int(),
      cumulativeMaintenance: z.number().int(),
      cumulativeDeficit: z.number().int(),
    }),
  ),
});
export type WeeklyDeficitResponse = z.infer<typeof WeeklyDeficitSchema>;

// ---------------------------------------------------------------------------
// Barcode lookup, label scan and AI estimate
// ---------------------------------------------------------------------------

export const BarcodeParamsSchema = z.strictObject({
  /** EAN-8, UPC-A or EAN-13, with a valid check digit. */
  code: z.string().regex(/^[0-9]{8,13}$/),
});

/** Nutrition values. Calories are whole kcal; macros are grams to one decimal. */
export const NutritionValuesSchema = z.strictObject({
  calories: z.number().int(),
  proteinG: z.number().nullable(),
  carbsG: z.number().nullable(),
  fatG: z.number().nullable(),
});
export type NutritionValues = z.infer<typeof NutritionValuesSchema>;

export const BarcodeProductSchema = z.strictObject({
  /** The 13-digit form for UPC-A and EAN-13; EAN-8 as given. */
  barcode: z.string(),
  /** Untrusted text from Open Food Facts: render as plain text only. */
  name: z.string().nullable(),
  /** Untrusted text from Open Food Facts: render as plain text only. */
  brand: z.string().nullable(),
  /** Untrusted text from Open Food Facts: render as plain text only. */
  servingDescription: z.string().nullable(),
  servingGrams: z.number().nullable(),
  per100g: NutritionValuesSchema,
  /** Null when the product lists no serving size. */
  perServing: NutritionValuesSchema.nullable(),
  source: z.literal('open_food_facts'),
  fetchedAt: DateTimeSchema,
});
export type BarcodeProduct = z.infer<typeof BarcodeProductSchema>;

/**
 * A result that is possible but worth a second look. calories_macros_mismatch: calories differ
 * from 4/4/9 kcal per gram of protein, carbs and fat by more than 25%. Common on valid labels
 * (fiber, sugar alcohols, rounding): show the values and ask the user to check them.
 */
export const MacroWarningSchema = z.enum(['calories_macros_mismatch']);
export type MacroWarning = z.infer<typeof MacroWarningSchema>;

/** What POST /food/label-scan read from the label, per serving. Nothing is saved. */
export const LabelScanResultSchema = z.strictObject({
  /** Model output, untrusted: render as plain text only. */
  servingDescription: z.string().nullable(),
  servingGrams: z.number().nullable(),
  calories: z.number().int(),
  proteinG: z.number(),
  carbsG: z.number(),
  fatG: z.number(),
  warnings: z.array(MacroWarningSchema),
});
export type LabelScanResult = z.infer<typeof LabelScanResultSchema>;

export const FOOD_DESCRIPTION_MAX_LENGTH = 500;

export const FoodEstimateRequestSchema = z.strictObject({
  description: z.string().trim().min(1).max(FOOD_DESCRIPTION_MAX_LENGTH),
});
export type FoodEstimateRequest = z.infer<typeof FoodEstimateRequestSchema>;

export const FoodEstimateItemSchema = z.strictObject({
  /** Model output, untrusted: render as plain text only. */
  name: z.string(),
  /** A modest and a generous portion of this item. */
  caloriesLow: z.number().int(),
  caloriesHigh: z.number().int(),
});

const EstimateMacrosSchema = z.strictObject({
  calories: z.number().int(),
  proteinG: z.number(),
  carbsG: z.number(),
  fatG: z.number(),
});

/**
 * POST /food/estimate. Nothing is saved: after the user confirms, the app saves the entry with
 * POST /food-logs, source ai_estimate and aiNotes. The top-level values are the midpoint of the
 * range plus a 10% margin; range holds the full low and high totals for display.
 */
export const FoodEstimateResponseSchema = z.strictObject({
  calories: z.number().int(),
  proteinG: z.number(),
  carbsG: z.number(),
  fatG: z.number(),
  /** Summed low (modest) and high (generous) ends of every item. */
  range: z.strictObject({ low: EstimateMacrosSchema, high: EstimateMacrosSchema }),
  items: z.array(FoodEstimateItemSchema),
  /** Model output, untrusted: render as plain text only. */
  assumptions: z.array(z.string()),
  /** The assumptions as ai_notes text (one "- " line each), ready for POST /food-logs. */
  aiNotes: z.string().nullable(),
  warnings: z.array(MacroWarningSchema),
});
export type FoodEstimateResponse = z.infer<typeof FoodEstimateResponseSchema>;

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

export const DeleteAccountRequestSchema = z.strictObject({
  /** The current password, checked again before anything is deleted. */
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;
