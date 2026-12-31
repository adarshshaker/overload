import { z } from 'zod';

import { DateTimeSchema, UuidSchema } from './common.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 1024;

export const EmailSchema = z.email().max(254);

/** IANA zone name such as 'America/New_York' or 'UTC'. The server checks it exists. */
export const TimeZoneSchema = z
  .string()
  .max(64)
  .regex(/^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/);

/** 256-bit refresh token, base64url without padding (43 characters). */
export const RefreshTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const RegisterRequestSchema = z.strictObject({
  email: EmailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  timeZone: TimeZoneSchema.optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

/** No minimum length here: a login must not reveal the password policy of an account. */
export const LoginRequestSchema = z.strictObject({
  email: EmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RefreshRequestSchema = z.strictObject({ refreshToken: RefreshTokenSchema });
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const LogoutRequestSchema = z.strictObject({ refreshToken: RefreshTokenSchema });
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>;

/** Returned by register, login and refresh. Send accessToken as `Authorization: Bearer`. */
export const AuthTokensResponseSchema = z.strictObject({
  userId: UuidSchema,
  tokenType: z.literal('Bearer'),
  accessToken: z.string(),
  accessTokenExpiresAt: DateTimeSchema,
  refreshToken: RefreshTokenSchema,
  refreshTokenExpiresAt: DateTimeSchema,
});
export type AuthTokensResponse = z.infer<typeof AuthTokensResponseSchema>;
