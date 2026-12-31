import {
  SYNC_PULL_TABLES,
  type SyncPulledChange,
  SyncPullQuerySchema,
  SyncPullResponseSchema,
  SyncPushRequestSchema,
  SyncPushResponseSchema,
} from '@overload/shared';
import type pg from 'pg';

import { withTransaction, withUserTransaction } from '../db.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { applyChanges, type EngineChange, type FieldWrite } from '../sync/engine.js';
import { readSql } from '../sync/store.js';
import { type DbRow, fieldToColumn, mapRow, normalize } from '../sync/tables.js';

const TAG = 'Sync';

export function createSyncRoutes(pool: pg.Pool): AnyRoute[] {
  return [
    defineRoute({
      method: 'post',
      path: '/sync/push',
      tag: TAG,
      summary: 'Push a batch of offline changes',
      description: [
        'Up to 500 changes, applied in one transaction: all or nothing.',
        'Conflicts resolve per field, last write wins by the client timestamp of each field, with server receive time as the tiebreaker. Client timestamps in the future count as the receive time.',
        'Idempotent: replaying a batch changes nothing (every result is unchanged).',
        'Server-derived fields (estimated1rm, isPr, a set’s programDayId, personal records, recommendations) are rejected as unknown fields.',
        'A change touching a row another user owns, or referencing one, fails the whole batch with 404.',
        'user_profile is one row per user and its id must be the user’s id (400 otherwise), so edits from several devices merge per field. Its maintenanceCalories is recomputed on every write; maintenanceCalories, adaptiveMaintenanceCalories and healthDataAiConsent are rejected as unknown fields (healthDataAiConsent changes only through PUT /profile). It cannot be deleted (400).',
      ].join('\n\n'),
      auth: true,
      body: SyncPushRequestSchema,
      response: SyncPushResponseSchema,
      errors: [404, 409, 413],
      handler: async ({ userId, body }) => {
        const receivedAt = Date.now();
        const changes: EngineChange[] = body.changes.map((change, index) => {
          const path = `body.changes.${index}`;
          if (change.op === 'delete') {
            return {
              table: change.table,
              id: change.id,
              op: 'delete',
              deletedAt: Date.parse(change.timestamp),
              path,
            };
          }
          const columns = fieldToColumn(change.table);
          const stamps = new Map(Object.entries(change.fieldTimestamps));
          const fields = new Map<string, FieldWrite>();
          for (const [field, value] of Object.entries(change.fields)) {
            const column = columns.get(field);
            const stamp = stamps.get(field);
            // Both are guaranteed by the schema; this keeps the type checker honest.
            if (!column || stamp === undefined) continue;
            fields.set(column.name, { value: normalize(column, value), c: Date.parse(stamp) });
          }
          return { table: change.table, id: change.id, op: 'upsert', fields, path };
        });
        const statuses = await withUserTransaction(pool, userId, (client) =>
          applyChanges(client, userId, changes, receivedAt),
        );
        return {
          results: body.changes.map((change, index) => ({
            table: change.table,
            id: change.id,
            status: statuses.at(index) ?? 'unchanged',
          })),
        };
      },
    }),
    defineRoute({
      method: 'get',
      path: '/sync/pull',
      tag: TAG,
      summary: 'Pull every change since a sync version',
      description:
        'Rows of the user changed after since, soft deletes included (deletedAt set), ordered by syncVersion. Repeat with nextSince while hasMore.',
      auth: true,
      query: SyncPullQuerySchema,
      response: SyncPullResponseSchema,
      handler: ({ userId, query }) =>
        withTransaction(pool, async (client) => {
          // Waits for the user's in-flight writes, so no lower sync_version can commit later.
          await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))', [
            userId,
          ]);
          const fetched: { version: number; change: SyncPulledChange }[] = [];
          for (const table of SYNC_PULL_TABLES) {
            const { rows } = await client.query<DbRow>(readSql(table).pull, [
              userId,
              query.since,
              query.limit + 1,
            ]);
            for (const row of rows) {
              fetched.push({
                version: row.sync_version,
                change: { table, row: mapRow(table, row) } as SyncPulledChange,
              });
            }
          }
          fetched.sort((a, b) => a.version - b.version);
          const page = fetched.slice(0, query.limit);
          return {
            changes: page.map((entry) => entry.change),
            nextSince: page.at(-1)?.version ?? query.since,
            hasMore: fetched.length > query.limit,
          };
        }),
    }),
  ];
}
