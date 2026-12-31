import {
  DateRangePageQuerySchema,
  IdParamsSchema,
  PageQuerySchema,
  type SyncPushTable,
} from '@overload/shared';
import type pg from 'pg';
import type { z } from 'zod';

import { type AnyRoute, defineRoute } from '../http/route.js';
import { uuidv7 } from '../ids.js';
import { getLive, listLive, restWrite } from '../sync/store.js';
import { type DatedTable, listByDate } from './date-list.js';

interface CrudOptions {
  table: SyncPushTable;
  /** Collection path, e.g. /water. */
  path: string;
  tag: string;
  /** Singular noun for summaries and 404 messages, e.g. 'Water log'. */
  what: string;
  create: z.ZodType<Record<string, unknown> & { id?: string | undefined }>;
  update: z.ZodType<Record<string, unknown>>;
  row: z.ZodType;
  page: z.ZodType;
  /** 'date': GET lists ?from=&to= newest first. 'id': GET lists everything in creation order. */
  list: 'date' | 'id';
  createDescription?: string;
  /** Extra routes mounted before /:id, so a literal segment like /summary wins. */
  before?: AnyRoute[];
}

/**
 * List, create, get, update and soft-delete for one synced table. Writes go through the sync
 * engine (restWrite), so REST and offline sync apply the same rules, and every query is scoped
 * to the authenticated user.
 */
export function crudRoutes(pool: pg.Pool, o: CrudOptions): AnyRoute[] {
  const lower = o.what.toLowerCase();
  const read = (client: pg.PoolClient | pg.Pool, userId: string, id: string) =>
    getLive(client, o.table, userId, id, { what: o.what });

  return [
    defineRoute({
      method: 'get',
      path: o.path,
      tag: o.tag,
      summary:
        o.list === 'date' ? `List ${lower}s in a date range, newest first` : `List ${lower}s`,
      auth: true,
      query: o.list === 'date' ? DateRangePageQuerySchema : PageQuerySchema,
      response: o.page,
      handler: ({ userId, query }) =>
        o.list === 'date'
          ? listByDate(
              pool,
              o.table as DatedTable,
              userId,
              query as z.output<typeof DateRangePageQuerySchema>,
            )
          : listLive(pool, o.table, userId, query),
    }),
    defineRoute({
      method: 'post',
      path: o.path,
      tag: o.tag,
      summary: `Create a ${lower}`,
      ...(o.createDescription === undefined ? {} : { description: o.createDescription }),
      auth: true,
      body: o.create,
      response: o.row,
      status: 201,
      errors: [409],
      handler: ({ userId, body }) => {
        const id = body.id ?? uuidv7();
        return restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([{ table: o.table, id, op: 'upsert', fields: body, expect: 'new' }]),
          (client) => read(client, userId, id),
        );
      },
    }),
    ...(o.before ?? []),
    defineRoute({
      method: 'get',
      path: `${o.path}/:id`,
      tag: o.tag,
      summary: `Get a ${lower}`,
      auth: true,
      params: IdParamsSchema,
      response: o.row,
      errors: [404],
      handler: ({ userId, params }) => read(pool, userId, params.id),
    }),
    defineRoute({
      method: 'patch',
      path: `${o.path}/:id`,
      tag: o.tag,
      summary: `Update a ${lower}`,
      auth: true,
      params: IdParamsSchema,
      body: o.update,
      response: o.row,
      errors: [404, 409],
      handler: ({ userId, params, body }) =>
        restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([
              { table: o.table, id: params.id, op: 'upsert', fields: body, expect: 'existing' },
            ]),
          (client) => read(client, userId, params.id),
        ),
    }),
    defineRoute({
      method: 'delete',
      path: `${o.path}/:id`,
      tag: o.tag,
      summary: `Delete a ${lower} (soft delete)`,
      auth: true,
      params: IdParamsSchema,
      response: null,
      errors: [404],
      handler: async ({ userId, params }) => {
        await restWrite(
          pool,
          userId,
          () =>
            Promise.resolve([{ table: o.table, id: params.id, op: 'delete', expect: 'existing' }]),
          () => Promise.resolve(undefined),
        );
        return undefined;
      },
    }),
  ];
}
