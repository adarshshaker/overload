import { once } from 'node:events';

import type { Response } from 'express';
import type pg from 'pg';

import { USER_TABLES, USERS_OMIT } from './user-tables.js';

/**
 * Streams every row the user owns as one JSON document:
 *
 *   { "format": "overload-export", "version": 1, "exportedAt": "...", "user": {...},
 *     "tables": { "<table>": [ <row>, ... ], ... } }
 *
 * Rows are the stored columns (snake_case) minus secrets. Everything is read in one
 * REPEATABLE READ, READ ONLY transaction, so the file is a consistent snapshot, and in pages
 * of EXPORT_PAGE_SIZE rows, so memory stays flat however much history the user has.
 */

export const EXPORT_FORMAT = 'overload-export';
export const EXPORT_VERSION = 1;
const EXPORT_PAGE_SIZE = 500;

// Built once from the fixed table list: identifiers never come from a request, and every
// value (user id, cursor, omitted columns) is a bind parameter.
const PAGE_SQL = new Map(
  USER_TABLES.map((t) => [
    t.name,
    t.key === 'id'
      ? `SELECT id, to_jsonb(t) - $3::text[] AS row FROM ${t.name} t
         WHERE user_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $4`
      : `SELECT NULL::uuid AS id, to_jsonb(t) - $3::text[] AS row FROM ${t.name} t
         WHERE user_id = $1 AND $2::uuid IS NULL ORDER BY 2 LIMIT $4`,
  ]),
);

const USER_SQL = `SELECT to_jsonb(u) - $2::text[] AS row FROM users u WHERE id = $1`;

export async function streamUserExport(
  pool: pg.Pool,
  userId: string,
  res: Response,
): Promise<void> {
  const client = await pool.connect();
  let ok = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const user = await client.query<{ row: unknown }>(USER_SQL, [userId, USERS_OMIT]);
    const exportedAt = new Date().toISOString();

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="overload-export-${exportedAt.slice(0, 10)}.json"`,
    );
    res.setHeader('Cache-Control', 'no-store');

    const write = async (chunk: string) => {
      if (res.destroyed) throw new Error('client went away during export');
      if (!res.write(chunk)) await once(res, 'drain');
    };

    await write(
      `{"format":${JSON.stringify(EXPORT_FORMAT)},"version":${EXPORT_VERSION},` +
        `"exportedAt":${JSON.stringify(exportedAt)},"user":${JSON.stringify(user.rows[0]?.row ?? null)},"tables":{`,
    );
    for (const [index, table] of USER_TABLES.entries()) {
      await write(`${index === 0 ? '' : ','}${JSON.stringify(table.name)}:[`);
      let after: string | null = null;
      let first = true;
      for (;;) {
        const page: pg.QueryResult<{ id: string | null; row: unknown }> = await client.query(
          PAGE_SQL.get(table.name) ?? '',
          [userId, after, table.omit, EXPORT_PAGE_SIZE],
        );
        if (page.rows.length > 0) {
          const body = page.rows.map((r) => JSON.stringify(r.row)).join(',');
          await write(`${first ? '' : ','}${body}`);
          first = false;
        }
        const last = page.rows.at(-1);
        if (table.key === null || page.rows.length < EXPORT_PAGE_SIZE || !last?.id) break;
        after = last.id;
      }
      await write(']');
    }
    await write('}}');
    await client.query('COMMIT');
    ok = true;
    res.end();
  } finally {
    if (!ok) {
      await client.query('ROLLBACK').catch(() => undefined);
      // Once headers are out, a 500 can't be sent. Destroying the socket makes the download
      // fail visibly instead of ending cleanly with a partial file.
      if (res.headersSent) res.destroy();
    }
    client.release();
  }
}
