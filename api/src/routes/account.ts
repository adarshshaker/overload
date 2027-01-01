import { DeleteAccountRequestSchema } from '@overload/shared';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';

import { deleteAccount } from '../account/delete.js';
import { streamUserExport } from '../account/export.js';
import type { Config } from '../config.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { dailyQuotaExceeded, takeDailyQuota } from '../usage.js';

const TAG = 'Account';

export function createAccountRoutes(pool: pg.Pool, config: Config): AnyRoute[] {
  // Someone holding a stolen access token must not be able to guess the password here.
  const deleteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `user:${req.userId ?? 'anonymous'}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' } },
  });

  return [
    defineRoute({
      method: 'get',
      path: '/me/export',
      tag: TAG,
      summary: 'Download all of your data as JSON',
      description: `A JSON file with every row you own in every table (password and token hashes left out), as one consistent snapshot, streamed. At most ${config.exportDailyLimit} exports per day (429 after that).`,
      auth: true,
      response: null,
      streamed: {
        contentType: 'application/json',
        description:
          'Sent as an attachment: { format: "overload-export", version: 1, exportedAt, user, tables: { <table>: [rows] } }. Rows use the stored column names.',
      },
      errors: [429],
      handler: async ({ userId, req, res }) => {
        if (!(await takeDailyQuota(pool, userId, 'data_export', config.exportDailyLimit))) {
          throw dailyQuotaExceeded('export');
        }
        try {
          await streamUserExport(pool, userId, res);
        } catch (err) {
          // Once streaming has started the error handler can't answer (headers are sent), and
          // so doesn't log; log here so a failed export is never silent.
          if (res.headersSent) req.log.error({ err }, 'data export failed mid-stream');
          throw err;
        }
        return undefined;
      },
    }),
    defineRoute({
      method: 'delete',
      path: '/me',
      tag: TAG,
      summary: 'Delete your account and all of its data',
      description:
        'Requires the current password again (403 if wrong; 5 attempts per 15 minutes). Hard-deletes the account and every row it owns in one transaction and revokes every session: refresh tokens are deleted and access tokens stop working immediately. Cannot be undone.',
      auth: true,
      middleware: [deleteLimiter],
      body: DeleteAccountRequestSchema,
      response: null,
      errors: [403, 429],
      handler: async ({ userId, body }) => {
        await deleteAccount(pool, userId, body.password);
        return undefined;
      },
    }),
  ];
}
