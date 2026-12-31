import {
  CreateWorkoutSetRequestSchema,
  FinishWorkoutRequestSchema,
  IdParamsSchema,
  ListPersonalRecordsQuerySchema,
  ListWorkoutsQuerySchema,
  type PersonalRecord,
  PersonalRecordPageSchema,
  type Program,
  type ProgramDay,
  StartWorkoutRequestSchema,
  UpdateWorkoutSetRequestSchema,
  type Workout,
  type WorkoutDetail,
  WorkoutDetailSchema,
  WorkoutPageSchema,
  WorkoutSchema,
  type WorkoutSet,
  WorkoutSetSchema,
} from '@overload/shared';
import type pg from 'pg';
import { z } from 'zod';

import type { Queryable } from '../db.js';
import { AppError } from '../errors.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { uuidv7 } from '../ids.js';
import {
  decodeCursor,
  encodeCursor,
  getLive,
  listLive,
  mapRows,
  restWrite,
} from '../sync/store.js';
import { type DbRow, selectList } from '../sync/tables.js';

const WORKOUTS_TAG = 'Workouts';
const SETS_TAG = 'Sets';
const PR_TAG = 'Personal records';
const MAX_DURATION_MINUTES = 1440;

const LIST_WORKOUTS_SQL = `
SELECT ${selectList('workouts')} FROM workouts
WHERE user_id = $1 AND deleted_at IS NULL AND local_date BETWEEN $2 AND $3
  AND ($4::date IS NULL OR (local_date, id) < ($4::date, $5::uuid))
ORDER BY local_date DESC, id DESC
LIMIT $6
`;

const WORKOUT_SETS_SQL = `SELECT ${selectList('workout_sets')} FROM workout_sets
  WHERE user_id = $1 AND workout_id = $2 AND deleted_at IS NULL ORDER BY id`;

const WorkoutCursorSchema = z.strictObject({ d: z.iso.date(), id: z.uuid() });

async function loadWorkout(db: Queryable, userId: string, id: string): Promise<WorkoutDetail> {
  const workout = await getLive<Workout>(db, 'workouts', userId, id, { what: 'Workout' });
  const { rows } = await db.query<DbRow>(WORKOUT_SETS_SQL, [userId, id]);
  return { ...workout, sets: mapRows<WorkoutSet>('workout_sets', rows) };
}

export function createWorkoutRoutes(pool: pg.Pool): AnyRoute[] {
  return [
    defineRoute({
      method: 'post',
      path: '/workouts',
      tag: WORKOUTS_TAG,
      summary: 'Start a workout',
      description:
        'With programDayId, the program and day names are snapshotted onto the workout so history survives renames.',
      auth: true,
      body: StartWorkoutRequestSchema,
      response: WorkoutSchema,
      status: 201,
      errors: [404, 409],
      handler: ({ userId, body }) => {
        const id = body.id ?? uuidv7();
        return restWrite(
          pool,
          userId,
          async (client) => {
            const fields: Record<string, unknown> = {
              startedAt: body.startedAt ?? new Date().toISOString(),
            };
            if (body.programDayId !== undefined) {
              const day = await getLive<ProgramDay>(
                client,
                'program_days',
                userId,
                body.programDayId,
                {
                  what: 'Program day',
                },
              );
              const program = await getLive<Program>(client, 'programs', userId, day.programId, {
                what: 'Program',
              });
              Object.assign(fields, {
                programId: program.id,
                programDayId: day.id,
                programName: program.name,
                programDayName: day.name,
              });
            }
            if (body.localDate !== undefined) {
              fields.localDate = body.localDate;
            } else {
              const { rows } = await client.query<{ today: string }>(
                `SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM users WHERE id = $1`,
                [userId],
              );
              fields.localDate = rows[0]?.today;
            }
            return [{ table: 'workouts', id, op: 'upsert', fields, expect: 'new' }];
          },
          (client) => getLive<Workout>(client, 'workouts', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'post',
      path: '/workouts/:id/finish',
      tag: WORKOUTS_TAG,
      summary: 'Finish a workout',
      description: 'Sets endedAt (default now) and durationMinutes.',
      auth: true,
      params: IdParamsSchema,
      body: FinishWorkoutRequestSchema,
      response: WorkoutSchema,
      errors: [404, 409],
      handler: ({ userId, params, body }) =>
        restWrite(
          pool,
          userId,
          async (client) => {
            const workout = await getLive<Workout>(client, 'workouts', userId, params.id, {
              forUpdate: true,
              what: 'Workout',
            });
            if (workout.endedAt !== null) {
              throw new AppError(409, 'ALREADY_FINISHED', 'Workout is already finished');
            }
            const endedAt = new Date(body.endedAt ?? Date.now());
            const minutes = Math.round(
              (endedAt.getTime() - Date.parse(workout.startedAt)) / 60_000,
            );
            if (minutes < 0) {
              throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
                { path: 'body.endedAt', message: 'endedAt must not be before startedAt' },
              ]);
            }
            return [
              {
                table: 'workouts',
                id: params.id,
                op: 'upsert',
                fields: {
                  endedAt: endedAt.toISOString(),
                  durationMinutes: Math.min(minutes, MAX_DURATION_MINUTES),
                },
                expect: 'existing',
              },
            ];
          },
          (client) => getLive<Workout>(client, 'workouts', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'get',
      path: '/workouts',
      tag: WORKOUTS_TAG,
      summary: 'List workouts in a date range, newest first',
      auth: true,
      query: ListWorkoutsQuerySchema,
      response: WorkoutPageSchema,
      handler: async ({ userId, query }) => {
        const after = decodeCursor(WorkoutCursorSchema, query.cursor);
        const { rows } = await pool.query<DbRow & { local_date: string }>(LIST_WORKOUTS_SQL, [
          userId,
          query.from,
          query.to,
          after?.d ?? null,
          after?.id ?? null,
          query.limit + 1,
        ]);
        const last = rows.length > query.limit ? rows[query.limit - 1] : undefined;
        return {
          items: mapRows<Workout>('workouts', rows.slice(0, query.limit)),
          nextCursor: last ? encodeCursor({ d: last.local_date, id: last.id }) : null,
        };
      },
    }),
    defineRoute({
      method: 'get',
      path: '/workouts/:id',
      tag: WORKOUTS_TAG,
      summary: 'Get a workout with its sets',
      auth: true,
      params: IdParamsSchema,
      response: WorkoutDetailSchema,
      errors: [404],
      handler: ({ userId, params }) => loadWorkout(pool, userId, params.id),
    }),

    // ----- sets -----
    defineRoute({
      method: 'post',
      path: '/workouts/:id/sets',
      tag: SETS_TAG,
      summary: 'Log a set',
      description:
        'The estimated 1RM is computed by the database and PR detection runs in the same transaction; the response carries isPr.',
      auth: true,
      params: IdParamsSchema,
      body: CreateWorkoutSetRequestSchema,
      response: WorkoutSetSchema,
      status: 201,
      errors: [404, 409],
      handler: ({ userId, params, body }) => {
        const id = body.id ?? uuidv7();
        return restWrite(
          pool,
          userId,
          async (client) => {
            await getLive(client, 'workouts', userId, params.id, {
              forUpdate: true,
              what: 'Workout',
            });
            await getLive(client, 'exercises', userId, body.exerciseId, { what: 'Exercise' });
            return [
              {
                table: 'workout_sets',
                id,
                op: 'upsert',
                fields: { ...body, workoutId: params.id },
                expect: 'new',
              },
            ];
          },
          (client) => getLive<WorkoutSet>(client, 'workout_sets', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'patch',
      path: '/sets/:id',
      tag: SETS_TAG,
      summary: 'Edit a set',
      description:
        'Recomputes the estimated 1RM and recalculates the PRs of the affected exercises from the remaining sets.',
      auth: true,
      params: IdParamsSchema,
      body: UpdateWorkoutSetRequestSchema,
      response: WorkoutSetSchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        restWrite(
          pool,
          userId,
          async (client) => {
            if (body.exerciseId !== undefined) {
              await getLive(client, 'exercises', userId, body.exerciseId, { what: 'Exercise' });
            }
            return [
              {
                table: 'workout_sets',
                id: params.id,
                op: 'upsert',
                fields: body,
                expect: 'existing',
              },
            ];
          },
          (client) => getLive<WorkoutSet>(client, 'workout_sets', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: '/sets/:id',
      tag: SETS_TAG,
      summary: 'Delete a set (soft delete)',
      description: 'A PR the set held is recalculated from the remaining sets.',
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
              { table: 'workout_sets', id: params.id, op: 'delete', expect: 'existing' },
            ]),
          () => Promise.resolve(undefined),
        );
        return undefined;
      },
    }),

    // ----- personal records -----
    defineRoute({
      method: 'get',
      path: '/prs',
      tag: PR_TAG,
      summary: 'Current personal records, overall and per program day',
      auth: true,
      query: ListPersonalRecordsQuerySchema,
      response: PersonalRecordPageSchema,
      handler: ({ userId, query }) =>
        listLive<PersonalRecord>(pool, 'personal_records', userId, query),
    }),
  ];
}
