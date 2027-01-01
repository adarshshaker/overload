import type { BarcodeProduct, NutritionValues } from '@overload/shared';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';

import { AppError } from '../errors.js';
import { validateBarcode } from './barcode.js';
import { cleanUntrustedText } from './untrusted-text.js';

/**
 * Barcode lookups against the Open Food Facts product API (v2), cached in Postgres.
 * Everything Open Food Facts returns is crowd-sourced and untrusted: numbers are bounded and
 * rounded, strings are cleaned and length-capped, and only the normalized result is cached.
 */

export const OFF_BASE_URL = 'https://world.openfoodfacts.org';
export const FOUND_TTL_DAYS = 30;
/** Unknown codes are re-checked sooner: products get added. */
export const NOT_FOUND_TTL_DAYS = 1;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const FIELDS = 'product_name,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments';
const KJ_PER_KCAL = 4.184;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface OpenFoodFactsOptions {
  userAgent: string;
  timeoutMs: number;
  fetch?: FetchLike;
  baseUrl?: string;
}

/** Open Food Facts sends numbers as numbers or as numeric strings. */
const NumberLike = z.union([z.number(), z.string()]).optional().nullable();

const OffResponseSchema = z.object({
  status: z.union([z.number(), z.string()]).optional(),
  product: z
    .object({
      product_name: z.unknown().optional(),
      brands: z.unknown().optional(),
      serving_size: z.unknown().optional(),
      serving_quantity: NumberLike,
      serving_quantity_unit: z.unknown().optional(),
      nutriments: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

function toNumber(value: unknown, max: number): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function nutrient(nutriments: Map<string, unknown>, key: string, suffix: string, max: number) {
  return toNumber(nutriments.get(`${key}_${suffix}`), max);
}

/** Per-100 g values, or null when there is no usable calorie figure. */
function per100g(nutriments: Map<string, unknown>): NutritionValues | null {
  // Pure fat is 900 kcal per 100 g; nothing edible is denser.
  let kcal = nutrient(nutriments, 'energy-kcal', '100g', 950);
  if (kcal === null) {
    const kj = nutrient(nutriments, 'energy', '100g', 950 * KJ_PER_KCAL);
    kcal = kj === null ? null : kj / KJ_PER_KCAL;
  }
  if (kcal === null) return null;
  const grams = (key: string) => {
    const g = nutrient(nutriments, key, '100g', 100);
    return g === null ? null : round1(g);
  };
  return {
    calories: Math.round(kcal),
    proteinG: grams('proteins'),
    carbsG: grams('carbohydrates'),
    fatG: grams('fat'),
  };
}

function perServing(
  nutriments: Map<string, unknown>,
  base: NutritionValues,
  servingGrams: number | null,
): NutritionValues | null {
  const kcal = nutrient(nutriments, 'energy-kcal', 'serving', 5_000);
  if (kcal !== null) {
    const grams = (key: string) => {
      const g = nutrient(nutriments, key, 'serving', 1_000);
      return g === null ? null : round1(g);
    };
    return {
      calories: Math.round(kcal),
      proteinG: grams('proteins'),
      carbsG: grams('carbohydrates'),
      fatG: grams('fat'),
    };
  }
  if (servingGrams === null) return null;
  const scale = servingGrams / 100;
  const scaled = (g: number | null) => (g === null ? null : round1(g * scale));
  return {
    calories: Math.round(base.calories * scale),
    proteinG: scaled(base.proteinG),
    carbsG: scaled(base.carbsG),
    fatG: scaled(base.fatG),
  };
}

/** The normalized product, or null when Open Food Facts has no usable nutrition for it. */
export function normalizeProduct(
  barcode: string,
  body: unknown,
  fetchedAt: Date,
): BarcodeProduct | null {
  const parsed = OffResponseSchema.safeParse(body);
  if (!parsed.success) return null;
  const { status, product } = parsed.data;
  if (!product || String(status) === '0') return null;
  const nutriments = new Map(Object.entries(product.nutriments ?? {}));
  const base = per100g(nutriments);
  if (!base) return null;
  const unit =
    typeof product.serving_quantity_unit === 'string' ? product.serving_quantity_unit : 'g';
  const quantity = unit.toLowerCase() === 'g' ? toNumber(product.serving_quantity, 2_000) : null;
  const servingGrams = quantity === null || quantity === 0 ? null : round1(quantity);
  return {
    barcode,
    name: cleanUntrustedText(product.product_name, 200),
    // "brands" is a comma-separated list; the first is the one to show.
    brand: cleanUntrustedText(
      typeof product.brands === 'string' ? product.brands.split(',')[0] : null,
      100,
    ),
    servingDescription: cleanUntrustedText(product.serving_size, 100),
    servingGrams,
    per100g: base,
    perServing: perServing(nutriments, base, servingGrams),
    source: 'open_food_facts',
    fetchedAt: fetchedAt.toISOString(),
  };
}

const upstreamUnavailable = () =>
  new AppError(502, 'UPSTREAM_UNAVAILABLE', 'The food database is unavailable. Try again shortly.');

export function createOpenFoodFactsClient(options: OpenFoodFactsOptions) {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const baseUrl = options.baseUrl ?? OFF_BASE_URL;

  /** found: false for an unknown product. Throws a 502 AppError for upstream failures. */
  return async function fetchProduct(barcode: string): Promise<BarcodeProduct | null> {
    // barcode is digits only (validated), so it is safe in the path.
    const url = `${baseUrl}/api/v2/product/${barcode}.json?fields=${FIELDS}`;
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { 'User-Agent': options.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw upstreamUnavailable();
    }
    if (res.status === 404) return null;
    if (!res.ok) throw upstreamUnavailable();
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > MAX_RESPONSE_BYTES) throw upstreamUnavailable();
    let body: unknown;
    try {
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_RESPONSE_BYTES) throw upstreamUnavailable();
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw upstreamUnavailable();
    }
    return normalizeProduct(barcode, body, new Date());
  };
}

export type FetchProduct = ReturnType<typeof createOpenFoodFactsClient>;

interface CacheRow {
  found: boolean;
  product: BarcodeProduct | null;
  fresh: boolean;
}

/**
 * Looks a code up: a fresh cache entry if there is one, else Open Food Facts. When the
 * upstream API fails, a stale entry is served rather than an error.
 */
export function createBarcodeLookup(pool: pg.Pool, fetchProduct: FetchProduct, logger?: Logger) {
  return async function lookup(code: string): Promise<BarcodeProduct> {
    const check = validateBarcode(code);
    if (!check.ok) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: 'params.code', message: check.reason },
      ]);
    }
    const barcode = check.gtin13;
    const { rows } = await pool.query<CacheRow>(
      `SELECT found, product,
              fetched_at > now() - make_interval(days => CASE WHEN found THEN $2::int ELSE $3::int END) AS fresh
       FROM food_barcode_cache WHERE barcode = $1`,
      [barcode, FOUND_TTL_DAYS, NOT_FOUND_TTL_DAYS],
    );
    const cached = rows[0];
    const notFound = () =>
      new AppError(404, 'PRODUCT_NOT_FOUND', 'No nutrition data found for this barcode');
    if (cached?.fresh) {
      if (cached.found && cached.product) return cached.product;
      throw notFound();
    }

    let product: BarcodeProduct | null;
    const started = Date.now();
    try {
      product = await fetchProduct(barcode);
    } catch (err) {
      logger?.warn({ latencyMs: Date.now() - started }, 'open food facts lookup failed');
      if (cached?.found && cached.product) return cached.product;
      throw err;
    }
    logger?.info(
      { latencyMs: Date.now() - started, found: product !== null },
      'open food facts lookup',
    );
    await pool.query(
      `INSERT INTO food_barcode_cache (barcode, found, product, fetched_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (barcode) DO UPDATE
         SET found = EXCLUDED.found, product = EXCLUDED.product, fetched_at = EXCLUDED.fetched_at`,
      [barcode, product !== null, product === null ? null : JSON.stringify(product)],
    );
    if (!product) throw notFound();
    return product;
  };
}
