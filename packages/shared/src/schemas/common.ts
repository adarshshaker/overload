import { z } from 'zod';

/** Any RFC 9562 UUID. Used for path params and references to existing rows. */
export const UuidSchema = z.uuid();

/** A UUIDv7. Required for ids the client generates (anything created offline). */
export const ClientIdSchema = z.uuid({ version: 'v7' });

/** A local calendar date, 'YYYY-MM-DD'. */
export const LocalDateSchema = z.iso.date();

/** Inclusive local-date range query params. Pair with checkRange. */
export const DateRangeShape = { from: LocalDateSchema, to: LocalDateSchema };
export const MAX_RANGE_DAYS = 366;

/** Inclusive date range checks: from <= to, at most 366 days. */
export function checkRange(q: { from: string; to: string }, ctx: z.core.$RefinementCtx): void {
  if (q.from > q.to) {
    ctx.addIssue({ code: 'custom', message: 'from must not be after to', path: ['from'] });
  } else if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_RANGE_DAYS) {
    ctx.addIssue({ code: 'custom', message: 'The range may span at most 366 days', path: ['to'] });
  }
}

/** An instant, ISO 8601 with an offset or Z. Responses always use UTC ('...Z'). */
export const DateTimeSchema = z.iso.datetime({ offset: true });

/** Weight in lbs: 0 to 2000, at most two decimals. */
export const WeightLbsSchema = z.number().min(0).max(2000).multipleOf(0.01);

/** RPE 1 to 10 in half steps. */
export const RpeSchema = z.number().min(1).max(10).multipleOf(0.5);

export const EquipmentTypeSchema = z.enum([
  'barbell',
  'dumbbell',
  'machine',
  'cable',
  'bodyweight',
  'other',
]);
export type EquipmentType = z.infer<typeof EquipmentTypeSchema>;

/** Columns every synced row has. */
export const RowMetaShape = {
  id: UuidSchema,
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
  /** Set when the row is soft-deleted. REST responses only return live rows. */
  deletedAt: DateTimeSchema.nullable(),
  /** Monotonic change counter; pass the highest seen to GET /sync/pull?since=. */
  syncVersion: z.number().int().nonnegative(),
};

export const CURSOR_MAX_LENGTH = 200;
export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 200;

/** Query params shared by every cursor-paginated list. */
export const PageQueryShape = {
  /** Opaque cursor from the previous page's nextCursor. */
  cursor: z
    .string()
    .max(CURSOR_MAX_LENGTH)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
};

export const PageQuerySchema = z.strictObject(PageQueryShape);
export type PageQuery = z.infer<typeof PageQuerySchema>;

/** A page of items. nextCursor is null on the last page. */
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const IdParamsSchema = z.strictObject({ id: UuidSchema });
export type IdParams = z.infer<typeof IdParamsSchema>;

/** Every error response. issues is present for validation errors only. */
export const ErrorResponseSchema = z.strictObject({
  error: z.strictObject({
    code: z.string(),
    message: z.string(),
    issues: z.array(z.strictObject({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** Requires at least one key, for PATCH bodies. */
export function nonEmpty<T extends z.ZodObject>(schema: T) {
  return schema.refine((value) => Object.keys(value).length > 0, {
    error: 'At least one field is required',
  });
}
