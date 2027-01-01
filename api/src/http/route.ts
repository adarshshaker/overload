import type { Request, RequestHandler, Response, Router } from 'express';
import multer from 'multer';
import { z } from 'zod';

import { AppError, type ErrorIssue } from '../errors.js';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface HandlerContext<Auth extends boolean, P, Q, B> {
  req: Request;
  res: Response;
  /** The verified user id from the access token. Only present on authenticated routes. */
  userId: Auth extends true ? string : undefined;
  params: P;
  query: Q;
  body: B;
}

/**
 * One endpoint: its schemas, its handler and its documentation. The same object mounts the
 * Express route, validates the request, and generates the OpenAPI document, so the docs can't
 * drift from what the server accepts.
 */
export interface RouteSpec<
  Auth extends boolean = boolean,
  P extends z.ZodType = z.ZodType,
  Q extends z.ZodType = z.ZodType,
  B extends z.ZodType = z.ZodType,
  R extends z.ZodType | null = z.ZodType | null,
> {
  method: HttpMethod;
  /** Express path, e.g. /exercises/:id. */
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: Auth;
  params?: P;
  query?: Q;
  body?: B;
  /** null means 204 No Content. */
  response: R;
  /** Success status. Default 200 (204 when response is null). */
  status?: number;
  /** Extra error statuses worth documenting, beyond 400/401/429/500. */
  errors?: number[];
  /** Runs before validation, e.g. rate limiters. */
  middleware?: RequestHandler[];
  /**
   * A multipart/form-data upload of exactly one file in `field` and nothing else. The file is
   * held in memory only (never written to disk) and is on ctx.req.file. Runs after middleware,
   * so rate limiters reject before any upload is read.
   */
  upload?: { field: string; maxBytes: number; description: string };
  /** The handler writes the response itself (e.g. a streamed download) and returns undefined. */
  streamed?: { contentType: string; description: string };
  handler: (
    ctx: HandlerContext<Auth, z.output<P>, z.output<Q>, z.output<B>>,
  ) => Promise<R extends z.ZodType ? z.input<R> : undefined>;
}

/** A route with its types erased, for lists of mixed routes. Each route is type-checked where defineRoute is called. */
export type AnyRoute = RouteSpec<boolean, z.ZodType, z.ZodType, z.ZodType, z.ZodType | null>;

export function defineRoute<
  Auth extends boolean,
  P extends z.ZodType = z.ZodUndefined,
  Q extends z.ZodType = z.ZodUndefined,
  B extends z.ZodType = z.ZodUndefined,
  R extends z.ZodType | null = null,
>(spec: RouteSpec<Auth, P, Q, B, R>): AnyRoute {
  return spec;
}

function toIssues(error: z.ZodError, where: string): ErrorIssue[] {
  return error.issues.slice(0, 50).map((issue) => ({
    path: [where, ...issue.path.map(String)].join('.'),
    message: issue.message,
  }));
}

/** Parses or throws a 400 listing each problem's path and message (never the input value). */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown, where: string) {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', toIssues(result.error, where));
  }
  return result.data;
}

/** A request with no body sends nothing, or an empty JSON object. Anything else is rejected. */
const NoBody = z.union([z.undefined(), z.strictObject({})]);
const NoInput = z.strictObject({});

export interface MountOptions {
  /** Check every response against its schema (development and test). A mismatch is a 500. */
  validateResponses: boolean;
  requireAuth: RequestHandler;
}

/**
 * Parses a single-file upload into memory. Any other part (a second file, a text field, a file
 * under another name) is rejected, as is a file over maxBytes: multer stops reading at the limit.
 */
function uploadMiddleware(upload: NonNullable<AnyRoute['upload']>): RequestHandler {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: upload.maxBytes, files: 1, fields: 0, parts: 1, headerPairs: 20 },
  }).single(upload.field);
  return (req, res, next) => {
    parse(req, res, (err: unknown) => {
      if (err === undefined || err === null) {
        next();
        return;
      }
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(
            new AppError(
              413,
              'PAYLOAD_TOO_LARGE',
              `The file is too large (at most ${upload.maxBytes / (1024 * 1024)} MB)`,
            ),
          );
          return;
        }
        next(
          new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
            {
              path: 'body',
              message: `Send exactly one file in the "${upload.field}" field and nothing else`,
            },
          ]),
        );
        return;
      }
      // Malformed multipart bodies (bad boundary, truncated): busboy errors.
      next(new AppError(400, 'INVALID_MULTIPART', 'The upload could not be read'));
    });
  };
}

export function mountRoute(router: Router, route: AnyRoute, options: MountOptions): void {
  const status = route.status ?? (route.response === null && !route.streamed ? 204 : 200);
  const handlers: RequestHandler[] = [];
  if (route.auth) handlers.push(options.requireAuth);
  handlers.push(...(route.middleware ?? []));
  if (route.upload) handlers.push(uploadMiddleware(route.upload));
  handlers.push(async (req, res) => {
    const params = parseInput(route.params ?? NoInput, req.params, 'params');
    const query = parseInput(route.query ?? NoInput, req.query, 'query');
    const body = parseInput(route.body ?? NoBody, req.body, 'body');
    const result = await route.handler({
      req,
      res,
      // Set by requireAuth, which runs first on every authenticated route.
      userId: req.userId,
      params,
      query,
      body,
    });
    if (route.streamed) return;
    if (route.response === null) {
      res.status(status).end();
      return;
    }
    if (options.validateResponses) {
      const checked = route.response.safeParse(result);
      if (!checked.success) {
        throw new Error(
          `Response for ${route.method.toUpperCase()} ${route.path} does not match its schema: ${checked.error.message}`,
        );
      }
    }
    res.status(status).json(result);
  });
  router[route.method](route.path, ...handlers);
}
