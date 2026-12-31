import { z } from 'zod';

import {
  DateTimeSchema,
  EquipmentTypeSchema,
  LocalDateSchema,
  RowMetaShape,
  UuidSchema,
} from './common.js';

/** One decimal place, as stored in numeric(_, 1) columns. */
const oneDecimal = (min: number, max: number) => z.number().min(min).max(max).multipleOf(0.1);

export const UserEquipmentFieldsShape = {
  equipmentType: EquipmentTypeSchema,
  /** Loadable increments in lbs (plates in pairs, each dumbbell, or the machine step). */
  incrementsLbs: z.array(z.number().positive().max(2000)).min(1).max(100),
};

export const BodyWeightLogFieldsShape = {
  localDate: LocalDateSchema,
  weightLbs: oneDecimal(50, 1000),
  notes: z.string().max(500).nullable(),
};

export const FoodSourceSchema = z.enum([
  'manual',
  'label_photo',
  'ai_estimate',
  'barcode',
  'food_photo',
]);

export const FoodLogFieldsShape = {
  localDate: LocalDateSchema,
  mealName: z.string().trim().min(1).max(50),
  calories: z.number().int().min(0).max(10000),
  proteinG: oneDecimal(0, 1000),
  carbsG: oneDecimal(0, 1000),
  fatG: oneDecimal(0, 1000),
  source: FoodSourceSchema,
  barcode: z
    .string()
    .regex(/^[0-9]{8,14}$/)
    .nullable(),
  servingDescription: z.string().max(200).nullable(),
  /** Model output. Untrusted: render as plain text only. */
  aiNotes: z.string().max(2000).nullable(),
};

export const WaterLogFieldsShape = {
  localDate: LocalDateSchema,
  amountOz: oneDecimal(0.1, 300),
};

const minutes = z.number().int().min(0).max(1440);

export const SleepLogFieldsShape = {
  /** The morning the night ended. */
  localDate: LocalDateSchema,
  sleepStart: DateTimeSchema,
  sleepEnd: DateTimeSchema,
  durationMinutes: minutes,
  deepMinutes: minutes.nullable(),
  remMinutes: minutes.nullable(),
  lightMinutes: minutes.nullable(),
  awakeMinutes: minutes.nullable(),
  restingHr: z.number().int().min(20).max(250).nullable(),
  hrvMs: oneDecimal(0.1, 500).nullable(),
  source: z.enum(['healthkit', 'health_connect', 'manual']),
};

export const UserEquipmentSchema = z.strictObject({ ...RowMetaShape, ...UserEquipmentFieldsShape });
export type UserEquipment = z.infer<typeof UserEquipmentSchema>;

export const BodyWeightLogSchema = z.strictObject({ ...RowMetaShape, ...BodyWeightLogFieldsShape });
export type BodyWeightLog = z.infer<typeof BodyWeightLogSchema>;

export const FoodLogSchema = z.strictObject({ ...RowMetaShape, ...FoodLogFieldsShape });
export type FoodLog = z.infer<typeof FoodLogSchema>;

export const WaterLogSchema = z.strictObject({ ...RowMetaShape, ...WaterLogFieldsShape });
export type WaterLog = z.infer<typeof WaterLogSchema>;

export const SleepLogSchema = z.strictObject({ ...RowMetaShape, ...SleepLogFieldsShape });
export type SleepLog = z.infer<typeof SleepLogSchema>;

/** Server-generated; read-only for clients. */
export const ProgressionRecommendationSchema = z.strictObject({
  ...RowMetaShape,
  exerciseId: UuidSchema,
  programDayId: UuidSchema.nullable(),
  forDate: LocalDateSchema,
  recommendedWeightLbs: z.number(),
  recommendedRepsMin: z.number().int(),
  recommendedRepsMax: z.number().int(),
  source: z.enum(['rules', 'model']),
  modelVersion: z.string().nullable(),
  /** Untrusted text: render as plain text only. */
  reason: z.string(),
  actualWeightLbs: z.number().nullable(),
  actualReps: z.number().int().nullable(),
  followed: z.boolean().nullable(),
});
export type ProgressionRecommendation = z.infer<typeof ProgressionRecommendationSchema>;
