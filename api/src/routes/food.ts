import {
  type BarcodeProduct,
  BarcodeParamsSchema,
  BarcodeProductSchema,
  type FoodEstimateResponse,
  FoodEstimateRequestSchema,
  FoodEstimateResponseSchema,
  LabelScanResultSchema,
} from '@overload/shared';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';

import { assumptionsToNotes, type FoodAi } from '../ai/food-ai.js';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { MAX_UPLOAD_BYTES, prepareLabelImage } from '../food/image.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { dailyQuotaExceeded, takeDailyQuota } from '../usage.js';

const TAG = 'Food';
const BARCODE_RATE_LIMIT = { windowMs: 60_000, max: 30 };

export interface FoodServices {
  /** Undefined when no AI provider is configured: the AI endpoints answer 503. */
  foodAi: FoodAi | undefined;
  lookupBarcode: (code: string) => Promise<BarcodeProduct>;
}

/** Per authenticated user (the routes run after requireAuth), never per IP. */
function perUserLimiter(windowMs: number, limit: number): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `user:${req.userId ?? 'anonymous'}`,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Slow down and try again shortly.',
      },
    },
  });
}

const aiUnavailable = () =>
  new AppError(503, 'AI_UNAVAILABLE', 'AI food features are not configured on this server.');

export function createFoodRoutes(
  pool: pg.Pool,
  config: Config,
  services: FoodServices,
): AnyRoute[] {
  const { foodAi } = services;
  // One budget shared by both AI endpoints.
  const aiLimiter = perUserLimiter(config.ai.rateLimit.windowMs, config.ai.rateLimit.max);
  const requireAi: RequestHandler = (_req, _res, next) => {
    next(foodAi ? undefined : aiUnavailable());
  };
  const takeAiQuota = async (userId: string) => {
    if (!(await takeDailyQuota(pool, userId, 'ai_request', config.ai.dailyCap))) {
      throw dailyQuotaExceeded('AI request');
    }
  };

  return [
    defineRoute({
      method: 'get',
      path: '/food/barcode/:code',
      tag: TAG,
      summary: 'Look up a barcode in Open Food Facts',
      description:
        'EAN-8, UPC-A or EAN-13 with a valid check digit (400 otherwise). Calories and macros per 100 g and, when the product lists a serving, per serving. Results are cached for 30 days (not-found for 1 day); a stale entry is served if Open Food Facts is down. Names, brands and serving text come from a crowd-sourced database: render them as plain text only. Nothing is saved to the log: POST /food-logs with source barcode to do that.',
      auth: true,
      middleware: [perUserLimiter(BARCODE_RATE_LIMIT.windowMs, BARCODE_RATE_LIMIT.max)],
      params: BarcodeParamsSchema,
      response: BarcodeProductSchema,
      errors: [404, 502],
      handler: ({ params }) => services.lookupBarcode(params.code),
    }),
    defineRoute({
      method: 'post',
      path: '/food/label-scan',
      tag: TAG,
      summary: 'Read a Nutrition Facts label from a photo',
      description:
        'The file type is checked from its bytes (JPEG or PNG; HEIC is refused with 415), then the image is re-encoded with all metadata (EXIF, GPS) removed and read by the vision model. Impossible values (negative numbers, macros heavier than the serving) are 422. Calories that miss 4/4/9 times the macros by more than 25% are returned with the calories_macros_mismatch warning, since fiber, sugar alcohols and rounding make valid labels miss it. Does not need healthDataAiConsent (that covers sleep and recovery data). The image is never stored. Nothing is saved to the log: POST /food-logs with source label_photo to do that. Counts toward the per-user AI rate limit and daily cap.',
      auth: true,
      middleware: [aiLimiter, requireAi],
      upload: {
        field: 'image',
        maxBytes: MAX_UPLOAD_BYTES,
        description: 'One JPEG or PNG photo, at most 3 MB and 25 megapixels.',
      },
      response: LabelScanResultSchema,
      errors: [413, 415, 422, 429, 503, 504],
      handler: async ({ req, userId }) => {
        const file = req.file;
        if (!file) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
            { path: 'body.image', message: 'An image file is required' },
          ]);
        }
        const jpeg = await prepareLabelImage(file.buffer);
        await takeAiQuota(userId);
        if (!foodAi) throw aiUnavailable();
        return foodAi.scanLabel(jpeg);
      },
    }),
    defineRoute({
      method: 'post',
      path: '/food/estimate',
      tag: TAG,
      summary: 'Estimate calories and macros from a description',
      description:
        'The model splits the meal into items and gives each a low (modest portion) and high (generous portion) value; each food appears once (a dish’s ingredients are not listed again). The logged calories and macros are the midpoint of the summed low-high range plus a 10% margin (AI_ESTIMATE_MARGIN); range returns the full low and high totals so the app can show them. Impossible values are 422; calories that miss 4/4/9 times the macros are returned with the calories_macros_mismatch warning. Does not need healthDataAiConsent (that covers sleep and recovery data). Nothing is saved: after the user confirms, POST /food-logs with source ai_estimate and the returned aiNotes. Counts toward the per-user AI rate limit and daily cap.',
      auth: true,
      middleware: [aiLimiter, requireAi],
      body: FoodEstimateRequestSchema,
      response: FoodEstimateResponseSchema,
      errors: [422, 429, 503, 504],
      handler: async ({ userId, body }): Promise<FoodEstimateResponse> => {
        await takeAiQuota(userId);
        if (!foodAi) throw aiUnavailable();
        const estimate = await foodAi.estimate(body.description);
        return { ...estimate, aiNotes: assumptionsToNotes(estimate.assumptions) };
      },
    }),
  ];
}
