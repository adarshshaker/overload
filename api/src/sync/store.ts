import { SYNC_PULL_TABLES, type SyncPullTable, type SyncPushTable } from '@overload/shared';
import type pg from 'pg';
import { z } from 'zod';

import { type Queryable, withUserTransaction } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { applyChanges, type ChangeStatus, type EngineChange, type FieldWrite } from './engine.js';
import { type DbRow, fieldToColumn, mapRow, normalize, selectList } from './tables.js';

interface ReadSql {
  getLive: string;
  getLiveForUpdate: string;
  listLive: string;
  pull: string;
}

function buildReadSql(table: SyncPullTable): ReadSql {
  const cols = selectList(table);
  return {
    getLive: `SELECT ${cols} FROM ${table} WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    getLiveForUpdate: `SELECT ${cols} FROM ${table}
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`,
    listLive: `SELECT ${cols} FROM ${table}
      WHERE user_id = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR id > $2::uuid)
      ORDER BY id LIMIT $3`,
    pull: `SELECT ${cols} FROM ${table}
      WHERE user_id = $1 AND sync_version > $2 ORDER BY sync_version LIMIT $3`,
  };
}

const READ_SQL = new Map<SyncPullTable, ReadSql>(SYNC_PULL_TABLES.map((t) => [t, buildReadSql(t)]));

export function readSql(table: SyncPullTable): ReadSql {
  const sql = READ_SQL.get(table);
  if (!sql) throw new Error(`no SQL for table ${table}`);
  return sql;
}

/** The user's live row, or a 404 (also for another user's row). */
export async function getLive<T>(
  db: Queryable,
  table: SyncPullTable,
  userId: string,
  id: string,
  options: { forUpdate?: boolean; what?: string } = {},
): Promise<T> {
  const sql = readSql(table);
  const { rows } = await db.query<DbRow>(options.forUpdate ? sql.getLiveForUpdate : sql.getLive, [
    id,
    userId,
  ]);
  const row = rows[0];
  if (!row) throw notFound(options.what);
  return mapRow(table, row) as T;
}

export function mapRows<T>(table: SyncPullTable, rows: DbRow[]): T[] {
  return rows.map((row) => mapRow(table, row) as T);
}

// ---------------------------------------------------------------------------
// Cursors: base64url JSON, validated on the way back in.
// ---------------------------------------------------------------------------

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<S extends z.ZodType>(
  schema: S,
  cursor: string | undefined,
): z.output<S> | undefined {
  if (cursor === undefined) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
    { path: 'query.cursor', message: 'Invalid cursor' },
  ]);
}

const IdCursorSchema = z.strictObject({ id: z.uuid() });

/** Live rows of the user in id (creation) order, one page. */
export async function listLive<T>(
  db: Queryable,
  table: SyncPullTable,
  userId: string,
  page: { cursor?: string | undefined; limit: number },
): Promise<{ items: T[]; nextCursor: string | null }> {
  const after = decodeCursor(IdCursorSchema, page.cursor)?.id ?? null;
  const { rows } = await db.query<DbRow>(readSql(table).listLive, [userId, after, page.limit + 1]);
  const items = mapRows<T>(table, rows.slice(0, page.limit));
  const last = rows.length > page.limit ? rows[page.limit - 1] : undefined;
  return { items, nextCursor: last ? encodeCursor({ id: last.id }) : null };
}

// ---------------------------------------------------------------------------
// REST writes go through the sync engine with server timestamps.
// ---------------------------------------------------------------------------

/** Converts a validated REST body (camelCase) to engine field writes stamped `now`. */
export function fieldWrites(
  table: SyncPushTable,
  body: Record<string, unknown>,
  now: number,
): Map<string, FieldWrite> {
  const columns = fieldToColumn(table);
  const out = new Map<string, FieldWrite>();
  for (const [field, value] of Object.entries(body)) {
    if (field === 'id' || value === undefined) continue;
    const column = columns.get(field);
    if (!column) throw new Error(`field ${field} is not writable on ${table}`);
    out.set(column.name, { value: normalize(column, value), c: now });
  }
  return out;
}

export interface RestChange {
  table: SyncPushTable;
  id: string;
  op: 'upsert' | 'delete';
  fields?: Record<string, unknown>;
  expect?: 'new' | 'existing';
}

/** Applies REST changes in one user transaction; fn may read the results in the same transaction. */
export async function restWrite<T>(
  pool: pg.Pool,
  userId: string,
  build: (client: pg.PoolClient) => Promise<RestChange[]>,
  read: (client: pg.PoolClient, statuses: ChangeStatus[]) => Promise<T>,
): Promise<T> {
  const now = Date.now();
  return withUserTransaction(pool, userId, async (client) => {
    const changes = await build(client);
    const engineChanges: EngineChange[] = changes.map((change) => {
      const engineChange: EngineChange = {
        table: change.table,
        id: change.id,
        op: change.op,
        path: 'body',
      };
      if (change.expect) engineChange.expect = change.expect;
      if (change.op === 'upsert')
        engineChange.fields = fieldWrites(change.table, change.fields ?? {}, now);
      else engineChange.deletedAt = now;
      return engineChange;
    });
    // Online writes report a clash (409) instead of renaming or replacing anything: the user is
    // there to pick another name. Offline pushes resolve clashes instead (see engine.ts).
    const statuses = await applyChanges(client, userId, engineChanges, now, {
      uniqueConflicts: 'reject',
    });
    return read(client, statuses);
  });
}
