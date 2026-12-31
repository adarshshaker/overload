import { z } from 'zod';

import { ClientIdSchema, DateTimeSchema, UuidSchema } from './common.js';
import {
  BodyWeightLogFieldsShape,
  BodyWeightLogSchema,
  FoodLogFieldsShape,
  FoodLogSchema,
  ProgressionRecommendationSchema,
  SleepLogFieldsShape,
  SleepLogSchema,
  UserEquipmentFieldsShape,
  UserEquipmentSchema,
  WaterLogFieldsShape,
  WaterLogSchema,
} from './logs.js';
import { UserProfileFieldsShape, UserProfileRowSchema } from './nutrition.js';
import {
  ExerciseFieldsShape,
  ExerciseSchema,
  PersonalRecordSchema,
  ProgramDayExerciseFieldsShape,
  ProgramDayExerciseSchema,
  ProgramDayFieldsShape,
  ProgramDaySchema,
  ProgramFieldsShape,
  ProgramSchema,
  WorkoutFieldsShape,
  WorkoutSchema,
  WorkoutSetFieldsShape,
  WorkoutSetSchema,
} from './training.js';

export const SYNC_PUSH_MAX_CHANGES = 500;
export const SYNC_PULL_LIMIT_DEFAULT = 500;
export const SYNC_PULL_LIMIT_MAX = 1000;

/**
 * Tables a client may push, in the order the server applies them (parents before children), so
 * one batch can create an exercise and the sets that reference it.
 */
export const SYNC_PUSH_TABLES = [
  'user_profile',
  'exercises',
  'programs',
  'program_days',
  'program_day_exercises',
  'workouts',
  'workout_sets',
  'user_equipment',
  'body_weight_logs',
  'food_logs',
  'water_logs',
  'sleep_logs',
] as const;
export const SyncPushTableSchema = z.enum(SYNC_PUSH_TABLES);
export type SyncPushTable = z.infer<typeof SyncPushTableSchema>;

/** Tables pull returns: everything pushable plus server-derived rows. */
export const SYNC_PULL_TABLES = [
  ...SYNC_PUSH_TABLES,
  'personal_records',
  'progression_recommendations',
] as const;
export const SyncPullTableSchema = z.enum(SYNC_PULL_TABLES);
export type SyncPullTable = z.infer<typeof SyncPullTableSchema>;

const FIELD_SHAPES = {
  user_profile: UserProfileFieldsShape,
  exercises: ExerciseFieldsShape,
  programs: ProgramFieldsShape,
  program_days: ProgramDayFieldsShape,
  program_day_exercises: ProgramDayExerciseFieldsShape,
  workouts: WorkoutFieldsShape,
  workout_sets: WorkoutSetFieldsShape,
  user_equipment: UserEquipmentFieldsShape,
  body_weight_logs: BodyWeightLogFieldsShape,
  food_logs: FoodLogFieldsShape,
  water_logs: WaterLogFieldsShape,
  sleep_logs: SleepLogFieldsShape,
} as const satisfies Record<SyncPushTable, z.core.$ZodShape>;

function upsertChange<T extends SyncPushTable>(table: T) {
  return z
    .strictObject({
      op: z.literal('upsert'),
      table: z.literal(table),
      /** Client-generated UUIDv7. Creates the row if it doesn't exist yet. */
      id: ClientIdSchema,
      /** Only the fields that changed. Server-derived fields are rejected as unknown. */
      fields: z
        .strictObject(FIELD_SHAPES[table])
        .partial()
        .refine((fields) => Object.keys(fields).length > 0, {
          error: 'At least one field is required',
        }),
      /** When the client changed each field: exactly one entry per key in fields. */
      fieldTimestamps: z.record(z.string().max(64), DateTimeSchema),
    })
    .refine(
      (change) => {
        const fields = Object.keys(change.fields).sort();
        const stamps = Object.keys(change.fieldTimestamps).sort();
        return fields.length === stamps.length && fields.every((key, i) => key === stamps[i]);
      },
      { error: 'fieldTimestamps must have exactly one entry per field', path: ['fieldTimestamps'] },
    );
}

export const SyncUpsertChangeSchema = z.discriminatedUnion('table', [
  upsertChange('user_profile'),
  upsertChange('exercises'),
  upsertChange('programs'),
  upsertChange('program_days'),
  upsertChange('program_day_exercises'),
  upsertChange('workouts'),
  upsertChange('workout_sets'),
  upsertChange('user_equipment'),
  upsertChange('body_weight_logs'),
  upsertChange('food_logs'),
  upsertChange('water_logs'),
  upsertChange('sleep_logs'),
]);
export type SyncUpsertChange = z.infer<typeof SyncUpsertChangeSchema>;

/**
 * Soft-deletes the row. A delete of a row the server never saw is ignored. The user_profile row
 * can't be deleted (400): it goes away only with the account (DELETE /me).
 */
export const SyncDeleteChangeSchema = z.strictObject({
  op: z.literal('delete'),
  table: SyncPushTableSchema,
  id: UuidSchema,
  /** When the client deleted it. */
  timestamp: DateTimeSchema,
});
export type SyncDeleteChange = z.infer<typeof SyncDeleteChangeSchema>;

export const SyncChangeSchema = z.discriminatedUnion('op', [
  SyncUpsertChangeSchema,
  SyncDeleteChangeSchema,
]);
export type SyncChange = z.infer<typeof SyncChangeSchema>;

export const SyncPushRequestSchema = z.strictObject({
  changes: z.array(SyncChangeSchema).min(1).max(SYNC_PUSH_MAX_CHANGES),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;

export const SyncChangeStatusSchema = z.enum([
  /** The row was created or at least one field changed. */
  'applied',
  /** Nothing changed: every field lost to a newer write, or the change was a replay. */
  'unchanged',
  /** A delete of a row the server doesn't have. */
  'ignored',
]);

export const SyncPushResponseSchema = z.strictObject({
  results: z.array(
    z.strictObject({ table: SyncPushTableSchema, id: UuidSchema, status: SyncChangeStatusSchema }),
  ),
});
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

export const SyncPullQuerySchema = z.strictObject({
  /** The nextSince of the previous pull; 0 for a first sync. */
  since: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.coerce.number().int().min(1).max(SYNC_PULL_LIMIT_MAX).default(SYNC_PULL_LIMIT_DEFAULT),
});
export type SyncPullQuery = z.infer<typeof SyncPullQuerySchema>;

const pulled = <T extends SyncPullTable, R extends z.ZodType>(table: T, row: R) =>
  z.strictObject({ table: z.literal(table), row });

/** One changed row, soft-deleted rows included (deletedAt set). */
export const SyncPulledChangeSchema = z.discriminatedUnion('table', [
  pulled('user_profile', UserProfileRowSchema),
  pulled('exercises', ExerciseSchema),
  pulled('programs', ProgramSchema),
  pulled('program_days', ProgramDaySchema),
  pulled('program_day_exercises', ProgramDayExerciseSchema),
  pulled('workouts', WorkoutSchema),
  pulled('workout_sets', WorkoutSetSchema),
  pulled('user_equipment', UserEquipmentSchema),
  pulled('body_weight_logs', BodyWeightLogSchema),
  pulled('food_logs', FoodLogSchema),
  pulled('water_logs', WaterLogSchema),
  pulled('sleep_logs', SleepLogSchema),
  pulled('personal_records', PersonalRecordSchema),
  pulled('progression_recommendations', ProgressionRecommendationSchema),
]);
export type SyncPulledChange = z.infer<typeof SyncPulledChangeSchema>;

export const SyncPullResponseSchema = z.strictObject({
  /** Ordered by row.syncVersion. */
  changes: z.array(SyncPulledChangeSchema),
  /** Pass as since on the next pull. */
  nextSince: z.number().int().nonnegative(),
  /** More changes are waiting: pull again with nextSince. */
  hasMore: z.boolean(),
});
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;
