import { z } from 'zod';

import {
  ClientIdSchema,
  DateTimeSchema,
  EquipmentTypeSchema,
  LocalDateSchema,
  nonEmpty,
  PageQueryShape,
  pageSchema,
  RowMetaShape,
  RpeSchema,
  UuidSchema,
  WeightLbsSchema,
} from './common.js';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const MovementPatternSchema = z.enum(['bilateral', 'unilateral']);
export const MuscleGroupSchema = z.enum([
  'chest',
  'back',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'core',
  'full_body',
  'other',
]);
export const PrScopeSchema = z.enum(['overall', 'program_day']);

const NameSchema = z.string().trim().min(1).max(100);
const TargetRpeSchema = z.number().min(5).max(10).multipleOf(0.5);

// ---------------------------------------------------------------------------
// Writable fields per table. REST create/update bodies and sync push changes both use these
// shapes, so the same field rules apply however a row is written. Server-derived columns
// (estimated1rm, isPr, a set's programDayId, personal records) never appear here.
// ---------------------------------------------------------------------------

export const ExerciseFieldsShape = {
  name: NameSchema,
  equipmentType: EquipmentTypeSchema,
  movementPattern: MovementPatternSchema,
  muscleGroup: MuscleGroupSchema,
  notes: z.string().max(2000).nullable(),
};

export const ProgramFieldsShape = {
  name: NameSchema,
  description: z.string().max(2000).nullable(),
  isActive: z.boolean(),
};

export const ProgramDayFieldsShape = {
  programId: UuidSchema,
  name: NameSchema,
  dayOrder: z.number().int().min(1).max(31),
};

export const ProgramDayExerciseFieldsShape = {
  programDayId: UuidSchema,
  exerciseId: UuidSchema,
  position: z.number().int().min(1).max(50),
  targetSets: z.number().int().min(1).max(20),
  repRangeMin: z.number().int().min(1).max(100),
  repRangeMax: z.number().int().min(1).max(100),
  targetRpe: TargetRpeSchema.nullable(),
};

export const WorkoutFieldsShape = {
  programId: UuidSchema.nullable(),
  programDayId: UuidSchema.nullable(),
  programName: z.string().max(100).nullable(),
  programDayName: z.string().max(100).nullable(),
  localDate: LocalDateSchema,
  startedAt: DateTimeSchema,
  endedAt: DateTimeSchema.nullable(),
  durationMinutes: z.number().int().min(0).max(1440).nullable(),
};

export const WorkoutSetFieldsShape = {
  workoutId: UuidSchema,
  exerciseId: UuidSchema,
  setNumber: z.number().int().min(1).max(100),
  reps: z.number().int().min(1).max(100),
  weightLbs: WeightLbsSchema,
  rpe: RpeSchema.nullable(),
};

// ---------------------------------------------------------------------------
// Rows (responses and sync pull)
// ---------------------------------------------------------------------------

export const ExerciseSchema = z.strictObject({ ...RowMetaShape, ...ExerciseFieldsShape });
export type Exercise = z.infer<typeof ExerciseSchema>;

export const ProgramSchema = z.strictObject({ ...RowMetaShape, ...ProgramFieldsShape });
export type Program = z.infer<typeof ProgramSchema>;

export const ProgramDaySchema = z.strictObject({ ...RowMetaShape, ...ProgramDayFieldsShape });
export type ProgramDay = z.infer<typeof ProgramDaySchema>;

export const ProgramDayExerciseSchema = z.strictObject({
  ...RowMetaShape,
  ...ProgramDayExerciseFieldsShape,
});
export type ProgramDayExercise = z.infer<typeof ProgramDayExerciseSchema>;

export const WorkoutSchema = z.strictObject({ ...RowMetaShape, ...WorkoutFieldsShape });
export type Workout = z.infer<typeof WorkoutSchema>;

export const WorkoutSetSchema = z.strictObject({
  ...RowMetaShape,
  ...WorkoutSetFieldsShape,
  /** Copied from the workout by the server. */
  programDayId: UuidSchema.nullable(),
  /** Epley estimate computed by the database. */
  estimated1rm: z.number(),
  /** True when the set beat every earlier set of the exercise, overall or on its program day. */
  isPr: z.boolean(),
});
export type WorkoutSet = z.infer<typeof WorkoutSetSchema>;

export const PersonalRecordSchema = z.strictObject({
  ...RowMetaShape,
  exerciseId: UuidSchema,
  scope: PrScopeSchema,
  /** Null exactly when scope is 'overall'. */
  programDayId: UuidSchema.nullable(),
  weightLbs: z.number(),
  reps: z.number().int(),
  estimated1rm: z.number(),
  workoutSetId: UuidSchema.nullable(),
  achievedAt: DateTimeSchema,
});
export type PersonalRecord = z.infer<typeof PersonalRecordSchema>;

export const ProgramDayDetailSchema = ProgramDaySchema.extend({
  exercises: z.array(ProgramDayExerciseSchema),
});
export type ProgramDayDetail = z.infer<typeof ProgramDayDetailSchema>;

/** A program with its live days (by dayOrder) and their exercises (by position). */
export const ProgramDetailSchema = ProgramSchema.extend({
  days: z.array(ProgramDayDetailSchema),
});
export type ProgramDetail = z.infer<typeof ProgramDetailSchema>;

export const WorkoutDetailSchema = WorkoutSchema.extend({ sets: z.array(WorkoutSetSchema) });
export type WorkoutDetail = z.infer<typeof WorkoutDetailSchema>;

export const ExercisePageSchema = pageSchema(ExerciseSchema);
export const ProgramPageSchema = pageSchema(ProgramSchema);
export const WorkoutPageSchema = pageSchema(WorkoutSchema);
export const PersonalRecordPageSchema = pageSchema(PersonalRecordSchema);

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export const CreateExerciseRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  ...ExerciseFieldsShape,
  notes: ExerciseFieldsShape.notes.optional(),
});
export type CreateExerciseRequest = z.infer<typeof CreateExerciseRequestSchema>;

export const UpdateExerciseRequestSchema = nonEmpty(z.strictObject(ExerciseFieldsShape).partial());
export type UpdateExerciseRequest = z.infer<typeof UpdateExerciseRequestSchema>;

export const CreateProgramRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  name: ProgramFieldsShape.name,
  description: ProgramFieldsShape.description.optional(),
});
export type CreateProgramRequest = z.infer<typeof CreateProgramRequestSchema>;

/** isActive is changed only through POST /programs/:id/activate. */
export const UpdateProgramRequestSchema = nonEmpty(
  z
    .strictObject({ name: ProgramFieldsShape.name, description: ProgramFieldsShape.description })
    .partial(),
);
export type UpdateProgramRequest = z.infer<typeof UpdateProgramRequestSchema>;

export const CreateProgramDayRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  name: ProgramDayFieldsShape.name,
});
export type CreateProgramDayRequest = z.infer<typeof CreateProgramDayRequestSchema>;

export const UpdateProgramDayRequestSchema = z.strictObject({ name: ProgramDayFieldsShape.name });
export type UpdateProgramDayRequest = z.infer<typeof UpdateProgramDayRequestSchema>;

function distinctIds(max: number) {
  return z
    .array(UuidSchema)
    .min(1)
    .max(max)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'ids must be distinct' });
}

/** Every live day of the program, in the new order. */
export const ReorderProgramDaysRequestSchema = z.strictObject({ ids: distinctIds(31) });
export type ReorderProgramDaysRequest = z.infer<typeof ReorderProgramDaysRequestSchema>;

/** Every live exercise of the program day, in the new order. */
export const ReorderProgramDayExercisesRequestSchema = z.strictObject({ ids: distinctIds(50) });
export type ReorderProgramDayExercisesRequest = z.infer<
  typeof ReorderProgramDayExercisesRequestSchema
>;

export const CreateProgramDayExerciseRequestSchema = z
  .strictObject({
    id: ClientIdSchema.optional(),
    exerciseId: UuidSchema,
    targetSets: ProgramDayExerciseFieldsShape.targetSets,
    repRangeMin: ProgramDayExerciseFieldsShape.repRangeMin,
    repRangeMax: ProgramDayExerciseFieldsShape.repRangeMax,
    targetRpe: ProgramDayExerciseFieldsShape.targetRpe.optional(),
  })
  .refine((value) => value.repRangeMin <= value.repRangeMax, {
    error: 'repRangeMin must not exceed repRangeMax',
    path: ['repRangeMin'],
  });
export type CreateProgramDayExerciseRequest = z.infer<typeof CreateProgramDayExerciseRequestSchema>;

export const UpdateProgramDayExerciseRequestSchema = nonEmpty(
  z
    .strictObject({
      exerciseId: UuidSchema,
      targetSets: ProgramDayExerciseFieldsShape.targetSets,
      repRangeMin: ProgramDayExerciseFieldsShape.repRangeMin,
      repRangeMax: ProgramDayExerciseFieldsShape.repRangeMax,
      targetRpe: ProgramDayExerciseFieldsShape.targetRpe,
    })
    .partial(),
);
export type UpdateProgramDayExerciseRequest = z.infer<typeof UpdateProgramDayExerciseRequestSchema>;

export const StartWorkoutRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  /** The program day being trained. Program and day names are snapshotted onto the workout. */
  programDayId: UuidSchema.optional(),
  /** Defaults to today in the user's time zone. */
  localDate: LocalDateSchema.optional(),
  /** Defaults to now. */
  startedAt: DateTimeSchema.optional(),
});
export type StartWorkoutRequest = z.infer<typeof StartWorkoutRequestSchema>;

export const FinishWorkoutRequestSchema = z.strictObject({
  /** Defaults to now. */
  endedAt: DateTimeSchema.optional(),
});
export type FinishWorkoutRequest = z.infer<typeof FinishWorkoutRequestSchema>;

const DateRangeShape = { from: LocalDateSchema, to: LocalDateSchema };
const MAX_RANGE_DAYS = 366;

/** Inclusive date range checks: from <= to, at most 366 days. */
function checkRange(q: { from: string; to: string }, ctx: z.core.$RefinementCtx): void {
  if (q.from > q.to) {
    ctx.addIssue({ code: 'custom', message: 'from must not be after to', path: ['from'] });
  } else if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_RANGE_DAYS) {
    ctx.addIssue({ code: 'custom', message: 'The range may span at most 366 days', path: ['to'] });
  }
}

export const ListWorkoutsQuerySchema = z
  .strictObject({ ...DateRangeShape, ...PageQueryShape })
  .superRefine(checkRange);
export type ListWorkoutsQuery = z.infer<typeof ListWorkoutsQuerySchema>;

export const CreateWorkoutSetRequestSchema = z.strictObject({
  id: ClientIdSchema.optional(),
  exerciseId: WorkoutSetFieldsShape.exerciseId,
  setNumber: WorkoutSetFieldsShape.setNumber,
  reps: WorkoutSetFieldsShape.reps,
  weightLbs: WorkoutSetFieldsShape.weightLbs,
  rpe: WorkoutSetFieldsShape.rpe.optional(),
});
export type CreateWorkoutSetRequest = z.infer<typeof CreateWorkoutSetRequestSchema>;

export const UpdateWorkoutSetRequestSchema = nonEmpty(
  z
    .strictObject({
      exerciseId: WorkoutSetFieldsShape.exerciseId,
      setNumber: WorkoutSetFieldsShape.setNumber,
      reps: WorkoutSetFieldsShape.reps,
      weightLbs: WorkoutSetFieldsShape.weightLbs,
      rpe: WorkoutSetFieldsShape.rpe,
    })
    .partial(),
);
export type UpdateWorkoutSetRequest = z.infer<typeof UpdateWorkoutSetRequestSchema>;

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export const StrengthTrendQuerySchema = z
  .strictObject({ ...DateRangeShape, programDayId: UuidSchema.optional() })
  .superRefine(checkRange);
export type StrengthTrendQuery = z.infer<typeof StrengthTrendQuerySchema>;

/** Best set (highest estimated 1RM) per training day. */
export const StrengthTrendResponseSchema = z.strictObject({
  points: z.array(
    z.strictObject({
      localDate: LocalDateSchema,
      setId: UuidSchema,
      estimated1rm: z.number(),
      weightLbs: z.number(),
      reps: z.number().int(),
    }),
  ),
});
export type StrengthTrendResponse = z.infer<typeof StrengthTrendResponseSchema>;

export const ExerciseVolumeQuerySchema = z.strictObject(DateRangeShape).superRefine(checkRange);
export type ExerciseVolumeQuery = z.infer<typeof ExerciseVolumeQuerySchema>;

/** Volume (reps x weight) per ISO week (Monday start). */
export const ExerciseVolumeResponseSchema = z.strictObject({
  weeks: z.array(
    z.strictObject({
      weekStart: LocalDateSchema,
      sets: z.number().int(),
      reps: z.number().int(),
      volumeLbs: z.number(),
    }),
  ),
});
export type ExerciseVolumeResponse = z.infer<typeof ExerciseVolumeResponseSchema>;

export const LastSessionQuerySchema = z.strictObject({
  programDayId: UuidSchema.optional(),
  /** Skip this workout, usually the one being logged right now. */
  excludeWorkoutId: UuidSchema.optional(),
});
export type LastSessionQuery = z.infer<typeof LastSessionQuerySchema>;

/** The most recent workout with sets of the exercise (on the program day, if given). */
export const LastSessionResponseSchema = z.strictObject({
  session: z
    .strictObject({
      workoutId: UuidSchema,
      localDate: LocalDateSchema,
      startedAt: DateTimeSchema,
      programDayId: UuidSchema.nullable(),
      sets: z.array(WorkoutSetSchema),
    })
    .nullable(),
});
export type LastSessionResponse = z.infer<typeof LastSessionResponseSchema>;

export const ListPersonalRecordsQuerySchema = z.strictObject(PageQueryShape);
export type ListPersonalRecordsQuery = z.infer<typeof ListPersonalRecordsQuerySchema>;
