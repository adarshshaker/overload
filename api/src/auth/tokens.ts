import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';

import type { Config } from '../config.js';
import { AppError } from '../errors.js';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A rotated refresh token still works this long after rotation (lost response, races). */
export const REFRESH_REUSE_GRACE_MS = 30_000;
const ALGORITHM = 'HS256';
const MAX_JWT_LENGTH = 4096;

export interface AccessToken {
  token: string;
  expiresAt: Date;
}

export interface AccessTokenService {
  sign(userId: string, now?: Date): Promise<AccessToken>;
  /** Returns the user id. Throws a 401 AppError for anything invalid or expired. */
  verify(token: string): Promise<string>;
}

const SubjectSchema = z.uuid();

export function unauthorized(message = 'Authentication required'): AppError {
  return new AppError(401, 'UNAUTHORIZED', message);
}

export function createAccessTokenService(jwt: Config['jwt']): AccessTokenService {
  return {
    async sign(userId, now = new Date()) {
      const issuedAt = Math.floor(now.getTime() / 1000);
      const exp = issuedAt + ACCESS_TOKEN_TTL_SECONDS;
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
        .setSubject(userId)
        .setIssuer(jwt.issuer)
        .setAudience(jwt.audience)
        .setIssuedAt(issuedAt)
        .setExpirationTime(exp)
        .setJti(randomUUID())
        .sign(jwt.secret);
      return { token, expiresAt: new Date(exp * 1000) };
    },

    async verify(token) {
      if (token.length === 0 || token.length > MAX_JWT_LENGTH) throw unauthorized();
      try {
        const { payload } = await jwtVerify(token, jwt.secret, {
          algorithms: [ALGORITHM],
          issuer: jwt.issuer,
          audience: jwt.audience,
          typ: 'JWT',
          requiredClaims: ['sub', 'exp', 'iat'],
        });
        const subject = SubjectSchema.safeParse(payload.sub);
        if (!subject.success) throw unauthorized();
        return subject.data;
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof joseErrors.JWTExpired) throw unauthorized('Access token expired');
        throw unauthorized();
      }
    },
  };
}

/** A random 256-bit refresh token, base64url (43 characters). */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only this SHA-256 digest is stored. */
export function hashRefreshToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}
