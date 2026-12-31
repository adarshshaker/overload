import type { DateRangePageQuery, Page } from '@overload/shared';
import type pg from 'pg';
import { z } from 'zod';

import { decodeCursor, encodeCursor, mapRows } from '../sync/store.js';
import { type DbRow, selectList } from '../sync/tables.js';

/** Log tables listed by date range, newest first. */
export type DatedTable = 'food_logs' | 'water_logs' | 'body_weight_logs';

const DateCursorSchema = z.strictObject({ d: z.iso.date(), id: z.uuid() });

// Built once from fixed table names; every value is a bind parameter. Served by the
// <table>_user_date_id_idx partial indexes.
function listSql(table: DatedTable): string {
  return `
SELECT ${selectList(table)}, local_date::text AS cursor_date FROM ${table}
WHERE user_id = $1 AND deleted_at IS NULL AND local_date BETWEEN $2 AND $3
  AND ($4::date IS NULL OR (local_date, id) < ($4::date, $5::uuid))
ORDER BY local_date DESC, id DESC
LIMIT $6`;
}

const LIST_SQL = new Map<DatedTable, string>(
  (['food_logs', 'water_logs', 'body_weight_logs'] as const).map((t) => [t, listSql(t)]),
);

/** One page of the user's live rows dated from..to, newest date first. */
export async function listByDate<T>(
  pool: pg.Pool,
  table: DatedTable,
  userId: string,
  query: DateRangePageQuery,
): Promise<Page<T>> {
  const after = decodeCursor(DateCursorSchema, query.cursor);
  const { rows } = await pool.query<DbRow & { cursor_date: string }>(LIST_SQL.get(table) ?? '', [
    userId,
    query.from,
    query.to,
    after?.d ?? null,
    after?.id ?? null,
    query.limit + 1,
  ]);
  const last = rows.length > query.limit ? rows[query.limit - 1] : undefined;
  return {
    items: mapRows<T>(table, rows.slice(0, query.limit)),
    nextCursor: last ? encodeCursor({ d: last.cursor_date, id: last.id }) : null,
  };
}

/** Today in the user's time zone, 'YYYY-MM-DD'. */
export async function localToday(db: pg.Pool | pg.PoolClient, userId: string): Promise<string> {
  const { rows } = await db.query<{ today: string }>(
    `SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM users WHERE id = $1`,
    [userId],
  );
  const today = rows[0]?.today;
  if (today === undefined) throw new Error('authenticated user has no users row');
  return today;
}
