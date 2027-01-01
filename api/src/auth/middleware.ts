import type { RequestHandler } from 'express';

import type { Db } from '../db.js';
import { type AccessTokenService, unauthorized } from './tokens.js';

/** A primary-key lookup: the account still exists and isn't soft-deleted. */
const USER_EXISTS_SQL = 'SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL';

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Verifies `Authorization: Bearer <jwt>` and sets req.userId from its subject. Every query on
 * user data is scoped by this id, never by anything in the request body.
 *
 * Access tokens are stateless, so a valid signature alone would keep a deleted account's
 * tokens working until they expire (15 minutes). The user-exists check closes that: deleting
 * an account revokes its access tokens immediately.
 */
export function createRequireAuth(tokens: AccessTokenService, db: Db): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? BEARER_RE.exec(header) : null;
    if (!match?.[1]) {
      next(unauthorized());
      return;
    }
    const verified = tokens.verify(match[1]).then(async (userId) => {
      const result = (await db.query(USER_EXISTS_SQL, [userId])) as { rowCount?: number | null };
      if (result.rowCount !== 1) throw unauthorized();
      return userId;
    });
    verified.then(
      (userId) => {
        req.userId = userId;
        next();
      },
      (err: unknown) => {
        next(err);
      },
    );
  };
}
