import { createHash } from 'node:crypto';

import {
  AuthTokensResponseSchema,
  LoginRequestSchema,
  LogoutRequestSchema,
  RefreshRequestSchema,
  RegisterRequestSchema,
} from '@overload/shared';
import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import type { AuthService } from '../auth/service.js';
import type { Config } from '../config.js';
import { type AnyRoute, defineRoute } from '../http/route.js';

const RATE_LIMITED = {
  error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again later.' },
};

function ipKey(req: Request): string {
  return ipKeyGenerator(req.ip ?? 'unknown');
}

/**
 * Per-email key: a hash of the normalized address, whether or not an account exists, so the
 * lock-out behaves identically for known and unknown emails.
 */
function emailKey(req: Request): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email !== 'string' || email.length > 254) return `ip:${ipKey(req)}`;
  return `email:${createHash('sha256').update(email.trim().toLowerCase()).digest('base64url')}`;
}

export function createAuthRoutes(auth: AuthService, config: Config): AnyRoute[] {
  const { windowMs, ipMax, emailMax } = config.authRateLimit;
  const common = {
    windowMs,
    standardHeaders: 'draft-8' as const,
    legacyHeaders: false,
    message: RATE_LIMITED,
  };
  // One budget per IP shared by every auth route.
  const perIp = rateLimit({ ...common, limit: ipMax, keyGenerator: ipKey });
  // Failed attempts per email: after emailMax failures the email is locked out until the window
  // passes. Successful requests don't count.
  const perEmail = rateLimit({
    ...common,
    limit: emailMax,
    keyGenerator: emailKey,
    skipSuccessfulRequests: true,
  });

  return [
    defineRoute({
      method: 'post',
      path: '/auth/register',
      tag: 'Auth',
      summary: 'Create an account and sign in',
      description:
        'Password: 10 to 1024 characters, stored as an argon2id hash. Returns a token pair.',
      auth: false,
      middleware: [perIp, perEmail],
      body: RegisterRequestSchema,
      response: AuthTokensResponseSchema,
      status: 201,
      errors: [409],
      handler: ({ body }) => auth.register(body),
    }),
    defineRoute({
      method: 'post',
      path: '/auth/login',
      tag: 'Auth',
      summary: 'Sign in with email and password',
      description:
        'Unknown email and wrong password return the same 401. Repeated failures for an email lock it out temporarily (429), whether or not the account exists.',
      auth: false,
      middleware: [perIp, perEmail],
      body: LoginRequestSchema,
      response: AuthTokensResponseSchema,
      handler: ({ body }) => auth.login(body),
    }),
    defineRoute({
      method: 'post',
      path: '/auth/refresh',
      tag: 'Auth',
      summary: 'Rotate a refresh token',
      description:
        'Returns a new token pair and invalidates the refresh token sent. For 30 seconds after rotation the old token still returns a new pair (a retry after a lost response, or two simultaneous refreshes). Reusing a rotated token after that revokes its whole family (every session descended from the same login).',
      auth: false,
      middleware: [perIp],
      body: RefreshRequestSchema,
      response: AuthTokensResponseSchema,
      handler: ({ body }) => auth.refresh(body.refreshToken),
    }),
    defineRoute({
      method: 'post',
      path: '/auth/logout',
      tag: 'Auth',
      summary: 'Sign out: revoke the refresh token family',
      description: 'Always 204, whether or not the token was valid.',
      auth: false,
      middleware: [perIp],
      body: LogoutRequestSchema,
      response: null,
      handler: async ({ body }) => {
        await auth.logout(body.refreshToken);
        return undefined;
      },
    }),
  ];
}
