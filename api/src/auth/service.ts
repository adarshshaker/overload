import { randomUUID } from 'node:crypto';

import type { AuthTokensResponse } from '@overload/shared';
import type pg from 'pg';

import { type Queryable, withTransaction } from '../db.js';
import { isPgError, PG_CHECK_VIOLATION, PG_UNIQUE_VIOLATION } from '../db/pg-errors.js';
import { AppError } from '../errors.js';
import { createDefaultEquipment } from '../nutrition/default-equipment.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  type AccessTokenService,
  generateRefreshToken,
  hashRefreshToken,
  REFRESH_REUSE_GRACE_MS,
  REFRESH_TOKEN_TTL_MS,
} from './tokens.js';

const INVALID_CREDENTIALS = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
const INVALID_REFRESH = () =>
  new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');

let dummyHash: Promise<string> | undefined;
/**
 * A real hash to verify against when the email is unknown, so an unknown email costs the same
 * argon2id work as a wrong password and the two can't be told apart by timing.
 */
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(generateRefreshToken());
  return dummyHash;
}

export interface AuthService {
  register(input: {
    email: string;
    password: string;
    timeZone?: string | undefined;
  }): Promise<AuthTokensResponse>;
  login(input: { email: string; password: string }): Promise<AuthTokensResponse>;
  refresh(refreshToken: string): Promise<AuthTokensResponse>;
  logout(refreshToken: string): Promise<void>;
}

export function createAuthService(pool: pg.Pool, tokens: AccessTokenService): AuthService {
  /** Stores a new refresh token (only its hash) in the family and signs an access token. */
  async function issue(db: Queryable, userId: string, familyId: string) {
    const refreshToken = generateRefreshToken();
    const { rows } = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4::double precision / 1000))
       RETURNING id, expires_at`,
      [userId, hashRefreshToken(refreshToken), familyId, REFRESH_TOKEN_TTL_MS],
    );
    const row = rows[0];
    if (!row) throw new Error('refresh token insert returned no row');
    const access = await tokens.sign(userId);
    const response: AuthTokensResponse = {
      userId,
      tokenType: 'Bearer',
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      refreshTokenExpiresAt: row.expires_at.toISOString(),
    };
    return { id: row.id, response };
  }

  return {
    async register({ email, password, timeZone }) {
      const passwordHash = await hashPassword(password);
      return withTransaction(pool, async (client) => {
        let userId: string;
        try {
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO users (email, password_hash, time_zone)
             VALUES ($1, $2, COALESCE($3, 'UTC')) RETURNING id`,
            [email, passwordHash, timeZone ?? null],
          );
          userId = rows[0]?.id ?? '';
        } catch (err) {
          if (isPgError(err, PG_UNIQUE_VIOLATION)) {
            throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
          }
          if (isPgError(err, PG_CHECK_VIOLATION)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
              { path: 'body.timeZone', message: 'Unknown time zone' },
            ]);
          }
          throw err;
        }
        await createDefaultEquipment(client, userId);
        const { response } = await issue(client, userId, randomUUID());
        return response;
      });
    },

    async login({ email, password }) {
      const { rows } = await pool.query<{ id: string; password_hash: string }>(
        'SELECT id, password_hash FROM users WHERE email = $1 AND deleted_at IS NULL',
        [email],
      );
      const user = rows[0];
      // Always run argon2id, even for an unknown email.
      const ok = await verifyPassword(password, user?.password_hash ?? (await getDummyHash()));
      if (!user || !ok) throw INVALID_CREDENTIALS();
      const { response } = await issue(pool, user.id, randomUUID());
      return response;
    },

    async refresh(refreshToken) {
      // The transaction commits a family revocation before the 401 is thrown, so the
      // revocation survives the error.
      const outcome = await withTransaction(pool, async (client) => {
        const { rows } = await client.query<{
          id: string;
          user_id: string;
          family_id: string;
          expired: boolean;
          revoked_at: Date | null;
          replaced_by: string | null;
          in_grace: boolean;
          family_live: boolean;
          user_deleted: boolean;
        }>(
          `SELECT rt.id, rt.user_id, rt.family_id, rt.expires_at <= now() AS expired,
                  rt.revoked_at, rt.replaced_by,
                  rt.revoked_at > now() - make_interval(secs => $2::double precision / 1000)
                    AS in_grace,
                  EXISTS (SELECT 1 FROM refresh_tokens f
                          WHERE f.family_id = rt.family_id AND f.revoked_at IS NULL
                            AND f.expires_at > now()) AS family_live,
                  u.deleted_at IS NOT NULL AS user_deleted
           FROM refresh_tokens rt
           JOIN users u ON u.id = rt.user_id
           WHERE rt.token_hash = $1
           FOR UPDATE OF rt`,
          [hashRefreshToken(refreshToken), REFRESH_REUSE_GRACE_MS],
        );
        const token = rows[0];
        if (!token) return { ok: false as const };
        if (token.user_deleted) return { ok: false as const };

        if (token.revoked_at !== null) {
          // A rotated token presented again within the grace window is a retry (the response
          // was lost) or a second simultaneous refresh, not theft: issue another pair in the
          // same family. Only while the family is still live: never after logout or a
          // reuse revocation.
          if (token.replaced_by !== null && token.in_grace && token.family_live && !token.expired) {
            const retry = await issue(client, token.user_id, token.family_id);
            return { ok: true as const, response: retry.response };
          }
          if (token.replaced_by !== null) {
            // Reuse of a rotated token after the window: someone else holds this family.
            await client.query(
              'UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL',
              [token.family_id],
            );
          }
          return { ok: false as const };
        }
        if (token.expired) return { ok: false as const };

        const next = await issue(client, token.user_id, token.family_id);
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1',
          [token.id, next.id],
        );
        return { ok: true as const, response: next.response };
      });
      if (!outcome.ok) throw INVALID_REFRESH();
      return outcome.response;
    },

    async logout(refreshToken) {
      // Ends the session: every token of the family. Unknown tokens are a silent no-op.
      await pool.query(
        `UPDATE refresh_tokens SET revoked_at = now()
         WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)
           AND revoked_at IS NULL`,
        [hashRefreshToken(refreshToken)],
      );
    },
  };
}
