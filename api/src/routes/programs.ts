import {
  CreateProgramDayExerciseRequestSchema,
  CreateProgramDayRequestSchema,
  CreateProgramRequestSchema,
  IdParamsSchema,
  PageQuerySchema,
  type Program,
  type ProgramDay,
  type ProgramDayDetail,
  ProgramDayDetailSchema,
  type ProgramDayExercise,
  ProgramDayExerciseSchema,
  ProgramDaySchema,
  type ProgramDetail,
  ProgramDetailSchema,
  ProgramPageSchema,
  ProgramSchema,
  ReorderProgramDayExercisesRequestSchema,
  ReorderProgramDaysRequestSchema,
  UpdateProgramDayExerciseRequestSchema,
  UpdateProgramDayRequestSchema,
  UpdateProgramRequestSchema,
} from '@overload/shared';
import type pg from 'pg';

import type { Queryable } from '../db.js';
import { AppError } from '../errors.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { uuidv7 } from '../ids.js';
import { getLive, listLive, mapRows, type RestChange, restWrite } from '../sync/store.js';
import { type DbRow, selectList } from '../sync/tables.js';

const TAG = 'Programs';
const MAX_DAYS = 31;
const MAX_DAY_EXERCISES = 50;

const DAYS_SQL = `SELECT ${selectList('program_days')} FROM program_days
  WHERE user_id = $1 AND program_id = $2 AND deleted_at IS NULL ORDER BY day_order, id`;
const DAY_EXERCISES_SQL = `SELECT ${selectList('program_day_exercises')} FROM program_day_exercises
  WHERE user_id = $1 AND program_day_id = ANY($2::uuid[]) AND deleted_at IS NULL
  ORDER BY position, id`;

async function loadDays(
  db: Queryable,
  userId: string,
  programId: string,
): Promise<ProgramDayDetail[]> {
  const days = mapRows<ProgramDay>(
    'program_days',
    (await db.query<DbRow>(DAYS_SQL, [userId, programId])).rows,
  );
  const exercises = mapRows<ProgramDayExercise>(
    'program_day_exercises',
    (await db.query<DbRow>(DAY_EXERCISES_SQL, [userId, days.map((d) => d.id)])).rows,
  );
  return days.map((day) => ({
    ...day,
    exercises: exercises.filter((e) => e.programDayId === day.id),
  }));
}

async function loadProgram(db: Queryable, userId: string, id: string): Promise<ProgramDetail> {
  const program = await getLive<Program>(db, 'programs', userId, id, { what: 'Program' });
  return { ...program, days: await loadDays(db, userId, id) };
}

async function loadDay(db: Queryable, userId: string, id: string): Promise<ProgramDayDetail> {
  const day = await getLive<ProgramDay>(db, 'program_days', userId, id, { what: 'Program day' });
  const { rows } = await db.query<DbRow>(DAY_EXERCISES_SQL, [userId, [id]]);
  return { ...day, exercises: mapRows<ProgramDayExercise>('program_day_exercises', rows) };
}

function sameSet(a: string[], b: string[]): boolean {
  const set = new Set(a);
  return a.length === b.length && b.every((id) => set.has(id));
}

function mustListAll(what: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
    { path: 'body.ids', message: `Must list every live ${what} exactly once` },
  ]);
}

export function createProgramRoutes(pool: pg.Pool): AnyRoute[] {
  const write = <T>(
    userId: string,
    build: (client: pg.PoolClient) => Promise<RestChange[]>,
    read: (client: pg.PoolClient) => Promise<T>,
  ) => restWrite(pool, userId, build, (client) => read(client));
  const none = () => Promise.resolve(undefined);

  return [
    // ----- programs -----
    defineRoute({
      method: 'get',
      path: '/programs',
      tag: TAG,
      summary: 'List programs',
      auth: true,
      query: PageQuerySchema,
      response: ProgramPageSchema,
      handler: ({ userId, query }) => listLive<Program>(pool, 'programs', userId, query),
    }),
    defineRoute({
      method: 'post',
      path: '/programs',
      tag: TAG,
      summary: 'Create a program',
      auth: true,
      body: CreateProgramRequestSchema,
      response: ProgramSchema,
      status: 201,
      errors: [409],
      handler: ({ userId, body }) => {
        const id = body.id ?? uuidv7();
        return write(
          userId,
          () =>
            Promise.resolve([{ table: 'programs', id, op: 'upsert', fields: body, expect: 'new' }]),
          (client) => getLive<Program>(client, 'programs', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'get',
      path: '/programs/:id',
      tag: TAG,
      summary: 'Get a program with its days and their exercises',
      description:
        'Days and exercises are bounded (31 days, 50 exercises per day), so not paginated.',
      auth: true,
      params: IdParamsSchema,
      response: ProgramDetailSchema,
      errors: [404],
      handler: ({ userId, params }) => loadProgram(pool, userId, params.id),
    }),
    defineRoute({
      method: 'patch',
      path: '/programs/:id',
      tag: TAG,
      summary: 'Update a program',
      auth: true,
      params: IdParamsSchema,
      body: UpdateProgramRequestSchema,
      response: ProgramSchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        write(
          userId,
          () =>
            Promise.resolve([
              { table: 'programs', id: params.id, op: 'upsert', fields: body, expect: 'existing' },
            ]),
          (client) => getLive<Program>(client, 'programs', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: '/programs/:id',
      tag: TAG,
      summary: 'Delete a program (soft delete, with its days and their exercises)',
      auth: true,
      params: IdParamsSchema,
      response: null,
      errors: [404],
      handler: async ({ userId, params }) => {
        await write(
          userId,
          () =>
            Promise.resolve([
              { table: 'programs', id: params.id, op: 'delete', expect: 'existing' },
            ]),
          none,
        );
        return undefined;
      },
    }),
    defineRoute({
      method: 'post',
      path: '/programs/:id/activate',
      tag: TAG,
      summary: 'Make this the active program',
      description: 'Deactivates every other program of the user in the same transaction.',
      auth: true,
      params: IdParamsSchema,
      response: ProgramSchema,
      errors: [404],
      handler: ({ userId, params }) =>
        write(
          userId,
          () =>
            Promise.resolve([
              {
                table: 'programs',
                id: params.id,
                op: 'upsert',
                fields: { isActive: true },
                expect: 'existing',
              },
            ]),
          (client) => getLive<Program>(client, 'programs', userId, params.id),
        ),
    }),

    // ----- program days -----
    defineRoute({
      method: 'post',
      path: '/programs/:id/days',
      tag: TAG,
      summary: 'Add a day to a program (appended last)',
      auth: true,
      params: IdParamsSchema,
      body: CreateProgramDayRequestSchema,
      response: ProgramDaySchema,
      status: 201,
      errors: [404, 409],
      handler: ({ userId, params, body }) => {
        const id = body.id ?? uuidv7();
        return write(
          userId,
          async (client) => {
            await getLive(client, 'programs', userId, params.id, {
              forUpdate: true,
              what: 'Program',
            });
            const { rows } = await client.query<{ next: number }>(
              `SELECT COALESCE(max(day_order), 0) + 1 AS next FROM program_days
               WHERE user_id = $1 AND program_id = $2 AND deleted_at IS NULL`,
              [userId, params.id],
            );
            const next = rows[0]?.next ?? 1;
            if (next > MAX_DAYS) {
              throw new AppError(409, 'LIMIT_REACHED', `A program has at most ${MAX_DAYS} days`);
            }
            return [
              {
                table: 'program_days',
                id,
                op: 'upsert',
                fields: { programId: params.id, name: body.name, dayOrder: next },
                expect: 'new',
              },
            ];
          },
          (client) => getLive<ProgramDay>(client, 'program_days', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'put',
      path: '/programs/:id/days/order',
      tag: TAG,
      summary: 'Reorder the days of a program',
      description: 'ids lists every live day of the program, in the new order.',
      auth: true,
      params: IdParamsSchema,
      body: ReorderProgramDaysRequestSchema,
      response: ProgramDetailSchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        write(
          userId,
          async (client) => {
            await getLive(client, 'programs', userId, params.id, {
              forUpdate: true,
              what: 'Program',
            });
            const { rows } = await client.query<DbRow>(DAYS_SQL, [userId, params.id]);
            if (
              !sameSet(
                rows.map((r) => r.id),
                body.ids,
              )
            )
              throw mustListAll('day of the program');
            return body.ids.map((id, index) => ({
              table: 'program_days' as const,
              id,
              op: 'upsert' as const,
              fields: { dayOrder: index + 1 },
            }));
          },
          (client) => loadProgram(client, userId, params.id),
        ),
    }),
    defineRoute({
      method: 'get',
      path: '/program-days/:id',
      tag: TAG,
      summary: 'Get a program day with its exercises',
      auth: true,
      params: IdParamsSchema,
      response: ProgramDayDetailSchema,
      errors: [404],
      handler: ({ userId, params }) => loadDay(pool, userId, params.id),
    }),
    defineRoute({
      method: 'patch',
      path: '/program-days/:id',
      tag: TAG,
      summary: 'Rename a program day',
      auth: true,
      params: IdParamsSchema,
      body: UpdateProgramDayRequestSchema,
      response: ProgramDaySchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        write(
          userId,
          () =>
            Promise.resolve([
              {
                table: 'program_days',
                id: params.id,
                op: 'upsert',
                fields: body,
                expect: 'existing',
              },
            ]),
          (client) => getLive<ProgramDay>(client, 'program_days', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: '/program-days/:id',
      tag: TAG,
      summary: 'Delete a program day (soft delete, with its exercises)',
      auth: true,
      params: IdParamsSchema,
      response: null,
      errors: [404],
      handler: async ({ userId, params }) => {
        await write(
          userId,
          () =>
            Promise.resolve([
              { table: 'program_days', id: params.id, op: 'delete', expect: 'existing' },
            ]),
          none,
        );
        return undefined;
      },
    }),

    // ----- program day exercises -----
    defineRoute({
      method: 'post',
      path: '/program-days/:id/exercises',
      tag: TAG,
      summary: 'Add an exercise to a program day (appended last)',
      auth: true,
      params: IdParamsSchema,
      body: CreateProgramDayExerciseRequestSchema,
      response: ProgramDayExerciseSchema,
      status: 201,
      errors: [404, 409],
      handler: ({ userId, params, body }) => {
        const id = body.id ?? uuidv7();
        return write(
          userId,
          async (client) => {
            await getLive(client, 'program_days', userId, params.id, {
              forUpdate: true,
              what: 'Program day',
            });
            await getLive(client, 'exercises', userId, body.exerciseId, { what: 'Exercise' });
            const { rows } = await client.query<{ next: number }>(
              `SELECT COALESCE(max(position), 0) + 1 AS next FROM program_day_exercises
               WHERE user_id = $1 AND program_day_id = $2 AND deleted_at IS NULL`,
              [userId, params.id],
            );
            const next = rows[0]?.next ?? 1;
            if (next > MAX_DAY_EXERCISES) {
              throw new AppError(
                409,
                'LIMIT_REACHED',
                `A program day has at most ${MAX_DAY_EXERCISES} exercises`,
              );
            }
            return [
              {
                table: 'program_day_exercises',
                id,
                op: 'upsert',
                fields: { ...body, programDayId: params.id, position: next },
                expect: 'new',
              },
            ];
          },
          (client) => getLive<ProgramDayExercise>(client, 'program_day_exercises', userId, id),
        );
      },
    }),
    defineRoute({
      method: 'put',
      path: '/program-days/:id/exercises/order',
      tag: TAG,
      summary: 'Reorder the exercises of a program day',
      description: 'ids lists every live exercise entry of the day, in the new order.',
      auth: true,
      params: IdParamsSchema,
      body: ReorderProgramDayExercisesRequestSchema,
      response: ProgramDayDetailSchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        write(
          userId,
          async (client) => {
            await getLive(client, 'program_days', userId, params.id, {
              forUpdate: true,
              what: 'Program day',
            });
            const { rows } = await client.query<DbRow>(DAY_EXERCISES_SQL, [userId, [params.id]]);
            if (
              !sameSet(
                rows.map((r) => r.id),
                body.ids,
              )
            )
              throw mustListAll('exercise of the day');
            return body.ids.map((id, index) => ({
              table: 'program_day_exercises' as const,
              id,
              op: 'upsert' as const,
              fields: { position: index + 1 },
            }));
          },
          (client) => loadDay(client, userId, params.id),
        ),
    }),
    defineRoute({
      method: 'patch',
      path: '/program-day-exercises/:id',
      tag: TAG,
      summary: 'Update an exercise prescription on a program day',
      auth: true,
      params: IdParamsSchema,
      body: UpdateProgramDayExerciseRequestSchema,
      response: ProgramDayExerciseSchema,
      errors: [404],
      handler: ({ userId, params, body }) =>
        write(
          userId,
          async (client) => {
            if (body.exerciseId !== undefined) {
              await getLive(client, 'exercises', userId, body.exerciseId, { what: 'Exercise' });
            }
            return [
              {
                table: 'program_day_exercises',
                id: params.id,
                op: 'upsert',
                fields: body,
                expect: 'existing',
              },
            ];
          },
          (client) =>
            getLive<ProgramDayExercise>(client, 'program_day_exercises', userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: '/program-day-exercises/:id',
      tag: TAG,
      summary: 'Remove an exercise from a program day (soft delete)',
      auth: true,
      params: IdParamsSchema,
      response: null,
      errors: [404],
      handler: async ({ userId, params }) => {
        await write(
          userId,
          () =>
            Promise.resolve([
              { table: 'program_day_exercises', id: params.id, op: 'delete', expect: 'existing' },
            ]),
          none,
        );
        return undefined;
      },
    }),
  ];
}
