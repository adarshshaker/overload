import {
  CreateExerciseRequestSchema,
  type Exercise,
  ExercisePageSchema,
  ExerciseSchema,
  ExerciseVolumeQuerySchema,
  ExerciseVolumeResponseSchema,
  IdParamsSchema,
  LastSessionQuerySchema,
  LastSessionResponseSchema,
  PageQuerySchema,
  StrengthTrendQuerySchema,
  StrengthTrendResponseSchema,
  UpdateExerciseRequestSchema,
  type WorkoutSet,
} from '@overload/shared';
import type pg from 'pg';

import type { Queryable } from '../db.js';
import { getExerciseWeeklyVolume } from '../db/queries/exercise-volume.js';
import { getStrengthTrend } from '../db/queries/strength-trend.js';
import { notFound } from '../errors.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { uuidv7 } from '../ids.js';
import { getLive, listLive, mapRows, restWrite } from '../sync/store.js';
import { type DbRow, selectList } from '../sync/tables.js';

const TAG = 'Exercises';

/** 404 unless the program day exists and is the user's (soft-deleted days still have history). */
export async function assertOwnProgramDay(
  db: Queryable,
  userId: string,
  id: string,
): Promise<void> {
  const { rowCount } = await db.query('SELECT 1 FROM program_days WHERE id = $1 AND user_id = $2', [
    id,
    userId,
  ]);
  if (rowCount !== 1) throw notFound('Program day');
}

const LAST_SESSION_SQL = `
SELECT w.id, w.local_date::text AS local_date, w.started_at, w.program_day_id
FROM workout_sets s
JOIN workouts w ON w.id = s.workout_id AND w.user_id = s.user_id
WHERE s.user_id = $1 AND s.exercise_id = $2
  AND ($3::uuid IS NULL OR s.program_day_id = $3::uuid)
  AND ($4::uuid IS NULL OR w.id <> $4::uuid)
  AND s.deleted_at IS NULL AND w.deleted_at IS NULL
ORDER BY w.started_at DESC, w.id DESC
LIMIT 1
`;

const SESSION_SETS_SQL = `
SELECT ${selectList('workout_sets')} FROM workout_sets
WHERE user_id = $1 AND workout_id = $2 AND exercise_id = $3 AND deleted_at IS NULL
ORDER BY set_number, id
`;

export function createExerciseRoutes(pool: pg.Pool): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: '/exercises',
      tag: TAG,
      summary: 'List exercises',
      auth: true,
      query: PageQuerySchema,
      response: ExercisePageSchema,
      handler: ({ userId, query }) => listLive<Exercise>(pool, 'exercises', userId, query),
    }),
    defineRoute({
      method: 'post',
      path: '/exercises',
      tag: TAG,
      summary: 'Create an exercise',
      auth: true,
      body: CreateExerciseRequestSchema,
      response: ExerciseSchema,
      status: 201,
      errors: [409],
      handler: ({ userId, body }) => {
        const id = body.id ?? uuidv7();
        return restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([
              { table: 'exercises', id, op: 'upsert', fields: body, expect: 'new' },
            ]),
          (client) => getLive<Exercise>(client, 'exercises', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'get',
      path: '/exercises/:id',
      tag: TAG,
      summary: 'Get an exercise',
      auth: true,
      params: IdParamsSchema,
      response: ExerciseSchema,
      errors: [404],
      handler: ({ userId, params }) => getLive<Exercise>(pool, 'exercises', userId, params.id),
    }),
    defineRoute({
      method: 'patch',
      path: '/exercises/:id',
      tag: TAG,
      summary: 'Update an exercise',
      auth: true,
      params: IdParamsSchema,
      body: UpdateExerciseRequestSchema,
      response: ExerciseSchema,
      errors: [404, 409],
      handler: ({ userId, params, body }) =>
        restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([
              { table: 'exercises', id: params.id, op: 'upsert', fields: body, expect: 'existing' },
            ]),
          (client) => getLive<Exercise>(client, 'exercises', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: '/exercises/:id',
      tag: TAG,
      summary: 'Delete an exercise (soft delete)',
      description: 'History (sets, records) keeps referencing it.',
      auth: true,
      params: IdParamsSchema,
      response: null,
      errors: [404],
      handler: async ({ userId, params }) => {
        await restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([
              { table: 'exercises', id: params.id, op: 'delete', expect: 'existing' },
            ]),
          () => Promise.resolve(undefined),
        );
        return undefined;
      },
    }),
    defineRoute({
      method: 'get',
      path: '/exercises/:id/trend',
      tag: TAG,
      summary: 'Strength trend: best estimated 1RM per training day',
      description: 'Overall, or only on one program day when programDayId is given.',
      auth: true,
      params: IdParamsSchema,
      query: StrengthTrendQuerySchema,
      response: StrengthTrendResponseSchema,
      errors: [404],
      handler: async ({ userId, params, query }) => {
        await getLive(pool, 'exercises', userId, params.id, { what: 'Exercise' });
        if (query.programDayId !== undefined) {
          await assertOwnProgramDay(pool, userId, query.programDayId);
        }
        const points = await getStrengthTrend(pool, userId, {
          exerciseId: params.id,
          from: query.from,
          to: query.to,
          ...(query.programDayId === undefined ? {} : { programDayId: query.programDayId }),
        });
        return { points };
      },
    }),
    defineRoute({
      method: 'get',
      path: '/exercises/:id/volume',
      tag: TAG,
      summary: 'Weekly volume of an exercise',
      auth: true,
      params: IdParamsSchema,
      query: ExerciseVolumeQuerySchema,
      response: ExerciseVolumeResponseSchema,
      errors: [404],
      handler: async ({ userId, params, query }) => {
        await getLive(pool, 'exercises', userId, params.id, { what: 'Exercise' });
        return { weeks: await getExerciseWeeklyVolume(pool, userId, params.id, query) };
      },
    }),
    defineRoute({
      method: 'get',
      path: '/exercises/:id/last-session',
      tag: TAG,
      summary: 'What you did last time',
      description:
        'The most recent workout with live sets of this exercise (on the program day, when given), with those sets. session is null when there is none.',
      auth: true,
      params: IdParamsSchema,
      query: LastSessionQuerySchema,
      response: LastSessionResponseSchema,
      errors: [404],
      handler: async ({ userId, params, query }) => {
        await getLive(pool, 'exercises', userId, params.id, { what: 'Exercise' });
        if (query.programDayId !== undefined) {
          await assertOwnProgramDay(pool, userId, query.programDayId);
        }
        const { rows } = await pool.query<{
          id: string;
          local_date: string;
          started_at: Date;
          program_day_id: string | null;
        }>(LAST_SESSION_SQL, [
          userId,
          params.id,
          query.programDayId ?? null,
          query.excludeWorkoutId ?? null,
        ]);
        const workout = rows[0];
        if (!workout) return { session: null };
        const sets = await pool.query<DbRow>(SESSION_SETS_SQL, [userId, workout.id, params.id]);
        return {
          session: {
            workoutId: workout.id,
            localDate: workout.local_date,
            startedAt: workout.started_at.toISOString(),
            programDayId: workout.program_day_id,
            sets: mapRows<WorkoutSet>('workout_sets', sets.rows),
          },
        };
      },
    }),
  ];
}
