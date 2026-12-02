import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors.js';
import type { Logger } from '../utils/logger.js';

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/** Terminal 404 for unmatched routes. */
export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'route_not_found', `No route for ${req.method} ${req.path}`));
}

/**
 * Single error sink. Unknown errors never leak stack traces or internals to the
 * client; they are logged in full and reported as a generic 500.
 */
export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const requestId = req.get('x-request-id') ?? undefined;

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        logger.error({ err, requestId }, 'request failed');
      } else {
        logger.warn(
          { code: err.code, statusCode: err.statusCode, requestId },
          'request rejected',
        );
      }

      const body: ErrorBody = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details === undefined ? {} : { details: err.details }),
          ...(requestId ? { requestId } : {}),
        },
      };
      res.status(err.statusCode).json(body);
      return;
    }

    logger.error({ err, requestId }, 'unhandled error');
    const body: ErrorBody = {
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred',
        ...(requestId ? { requestId } : {}),
      },
    };
    res.status(500).json(body);
  };
}
