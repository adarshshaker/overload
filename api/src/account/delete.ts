import type pg from 'pg';

import { verifyPassword } from '../auth/password.js';
import { withUserTransaction } from '../db.js';
import { AppError } from '../errors.js';
import { USER_TABLES } from './user-tables.js';

// One statement per table, from the fixed list, in dependency order (see user-tables.ts).
const DELETE_SQL = USER_TABLES.map((t) => `DELETE FROM ${t.name} WHERE user_id = $1`);

/**
 * Hard-deletes the account and every row it owns in one transaction, after checking the
 * current password again. Deleting refresh_tokens revokes every session; access tokens stop
 * working at once because requireAuth checks that the user still exists.
 */
export async function deleteAccount(
  pool: pg.Pool,
  userId: string,
  password: string,
): Promise<void> {
  const { rows } = await pool.query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1',
    [userId],
  );
  const hash = rows[0]?.password_hash;
  if (hash === undefined || !(await verifyPassword(password, hash))) {
    throw new AppError(403, 'INVALID_PASSWORD', 'The password is incorrect');
  }
  await withUserTransaction(pool, userId, async (client) => {
    for (const sql of DELETE_SQL) await client.query(sql, [userId]);
    const deleted = await client.query('DELETE FROM users WHERE id = $1', [userId]);
    if (deleted.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', 'Account not found');
  });
}
