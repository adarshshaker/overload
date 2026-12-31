import { z } from 'zod';

/**
 * Response body of GET /health.
 *
 * Pattern for every schema in this package: use `z.strictObject` so unknown
 * fields are rejected, and export the inferred type next to the schema.
 */
export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
