import type { RequestHandler } from 'express';

import { type AccessTokenService, unauthorized } from './tokens.js';

const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Verifies `Authorization: Bearer <jwt>` and sets req.userId from its subject. Every query on
 * user data is scoped by this id, never by anything in the request body.
 */
export function createRequireAuth(tokens: AccessTokenService): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? BEARER_RE.exec(header) : null;
    if (!match?.[1]) {
      next(unauthorized());
      return;
    }
    tokens.verify(match[1]).then(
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
