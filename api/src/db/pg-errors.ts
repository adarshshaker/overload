/** SQLSTATE codes the API maps to client errors. */
export const PG_UNIQUE_VIOLATION = '23505';
/** Raised by the deferred per-user uniqueness constraints (EXCLUDE ... WITH =). */
export const PG_EXCLUSION_VIOLATION = '23P01';
export const PG_FOREIGN_KEY_VIOLATION = '23503';
export const PG_CHECK_VIOLATION = '23514';
export const PG_NOT_NULL_VIOLATION = '23502';

export interface PgError {
  code: string;
  constraint?: string;
}

export function isPgError(err: unknown, code?: string): err is PgError {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = (err as { code?: unknown }).code;
  return typeof candidate === 'string' && (code === undefined || candidate === code);
}
