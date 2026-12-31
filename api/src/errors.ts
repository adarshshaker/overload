import type { ErrorRequestHandler, RequestHandler } from 'express';

import type { Config } from './config.js';

/** An error whose status, code and message are safe to send to the client. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Field-level problems for validation errors. Never include input values. */
    readonly issues?: ErrorIssue[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface ErrorIssue {
  path: string;
  message: string;
}

export interface ErrorBody {
  error: { code: string; message: string; issues?: ErrorIssue[]; stack?: string };
}

/** The 404 used for anything missing or owned by someone else: the two are indistinguishable. */
export function notFound(what = 'Resource'): AppError {
  return new AppError(404, 'NOT_FOUND', `${what} not found`);
}

interface HttpErrorLike {
  status?: unknown;
  type?: unknown;
}

interface Classified {
  status: number;
  code: string;
  message: string;
  issues?: ErrorIssue[] | undefined;
}

function classify(err: unknown): Classified {
  if (err instanceof AppError) {
    return { status: err.status, code: err.code, message: err.message, issues: err.issues };
  }

  // Errors raised by Express's body parser carry `type` and `status`.
  const httpErr = (typeof err === 'object' && err !== null ? err : {}) as HttpErrorLike;
  if (httpErr.type === 'entity.too.large') {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' };
  }
  if (httpErr.type === 'entity.parse.failed') {
    return { status: 400, code: 'INVALID_JSON', message: 'Request body is not valid JSON' };
  }
  if (typeof httpErr.status === 'number' && httpErr.status >= 400 && httpErr.status < 500) {
    return { status: httpErr.status, code: 'BAD_REQUEST', message: 'Bad request' };
  }

  return { status: 500, code: 'INTERNAL', message: 'Internal server error' };
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Not found'));
};

/**
 * Central error handler. Responses never include a stack trace in production, and 500 responses
 * always use a generic message. Full details go to the (redacted) log instead.
 */
export function createErrorHandler(config: Pick<Config, 'nodeEnv'>): ErrorRequestHandler {
  const exposeStack = config.nodeEnv !== 'production';

  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const { status, code, message, issues } = classify(err);
    if (status >= 500) {
      req.log.error({ err }, 'unhandled error');
    }

    const body: ErrorBody = { error: { code, message } };
    if (issues !== undefined) body.error.issues = issues;
    if (exposeStack && status >= 500 && err instanceof Error && err.stack !== undefined) {
      body.error.stack = err.stack;
    }
    res.status(status).json(body);
  };
}
