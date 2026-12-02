import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { ValidationError } from '../errors.js';

export interface RequestSchemas {
  body?: z.ZodType;
  params?: z.ZodType;
  query?: z.ZodType;
}

export interface ValidatedInput {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /**
       * Parsed input. We deliberately do not overwrite `req.body` / `req.query`:
       * Express 5 defines `req.query` as a getter, and mutating it throws.
       */
      validated?: ValidatedInput;
    }
  }
}

/**
 * Validate `body`, `params`, and `query` against Zod schemas.
 * All failures are collected and reported together.
 */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const validated: ValidatedInput = {};
    const issues: Array<{ location: string; path: string; message: string }> = [];

    for (const location of ['params', 'query', 'body'] as const) {
      const schema = schemas[location];
      if (!schema) continue;

      const result = schema.safeParse(req[location]);
      if (result.success) {
        validated[location] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({
            location,
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      }
    }

    if (issues.length > 0) {
      next(new ValidationError('Request validation failed', { issues }));
      return;
    }

    req.validated = validated;
    next();
  };
}
