import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { AppError } from '../errors.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  createAccessTokenService,
  generateRefreshToken,
  hashRefreshToken,
} from './tokens.js';

const jwt = {
  secret: new Uint8Array(Buffer.alloc(32, 3)),
  issuer: 'overload-api',
  audience: 'overload-app',
};
const service = createAccessTokenService(jwt);
const USER = '0190a000-0000-7000-8000-000000000001';

async function rejects(token: string, message = 'Authentication required') {
  const err = await service.verify(token).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).status).toBe(401);
  expect((err as AppError).message).toBe(message);
}

describe('access tokens', () => {
  it('round-trips the user id and expires in 15 minutes', async () => {
    const now = new Date();
    const { token, expiresAt } = await service.sign(USER, now);
    expect(await service.verify(token)).toBe(USER);
    expect(expiresAt.getTime() - Math.floor(now.getTime() / 1000) * 1000).toBe(
      ACCESS_TOKEN_TTL_SECONDS * 1000,
    );
  });

  it('rejects an expired token', async () => {
    const { token } = await service.sign(USER, new Date(Date.now() - 16 * 60 * 1000));
    await rejects(token, 'Access token expired');
  });

  it('rejects a wrong issuer, audience or key', async () => {
    const { token: otherIssuer } = await createAccessTokenService({ ...jwt, issuer: 'x' }).sign(
      USER,
    );
    const { token: otherAudience } = await createAccessTokenService({ ...jwt, audience: 'x' }).sign(
      USER,
    );
    const { token: otherKey } = await createAccessTokenService({
      ...jwt,
      secret: new Uint8Array(Buffer.alloc(32, 4)),
    }).sign(USER);
    await rejects(otherIssuer);
    await rejects(otherAudience);
    await rejects(otherKey);
  });

  it('rejects alg none and tokens without exp or a uuid subject', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: USER, iss: jwt.issuer, aud: jwt.audience, exp: 9_999_999_999, iat: 1 }),
    ).toString('base64url');
    await rejects(`${header}.${payload}.`);

    const noExp = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(USER)
      .setIssuer(jwt.issuer)
      .setAudience(jwt.audience)
      .setIssuedAt()
      .sign(jwt.secret);
    await rejects(noExp);

    const badSub = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject('admin')
      .setIssuer(jwt.issuer)
      .setAudience(jwt.audience)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(jwt.secret);
    await rejects(badSub);
  });
});

describe('refresh tokens', () => {
  it('are 256-bit base64url values, hashed with SHA-256', () => {
    const token = generateRefreshToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(hashRefreshToken(token)).toHaveLength(32);
    expect(generateRefreshToken()).not.toBe(token);
  });
});
