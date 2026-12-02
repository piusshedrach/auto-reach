import { Router, type Request } from 'express';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { validate } from '../middleware/validate.js';
import type { AgentExecutionResult } from '../providers/contracts.js';
import type { ServiceContext } from '../services/context.js';

const IdParams = z.object({ id: z.string().min(1) });

const ListQuery = z.object({
  businessId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const ProgressBody = z
  .object({
    message: z.string().min(1).max(2000),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const CompleteBody = z
  .object({
    status: z.enum(['completed', 'failed']).default('completed'),
    summary: z.string().max(4000).optional(),
    output: z.record(z.string(), z.unknown()).optional(),
    artifacts: z.array(z.string().min(1).max(1000)).max(200).optional(),
    error: z
      .object({
        code: z.string().min(1).max(100),
        message: z.string().min(1).max(4000),
      })
      .optional(),
  })
  .strict();

const FailureBody = z
  .object({
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(4000),
  })
  .strict();

const CancelBody = z
  .object({
    reason: z.string().trim().min(1).max(500).default('cancelled_by_operator'),
  })
  .strict()
  .default({ reason: 'cancelled_by_operator' });

const ReviewBody = z
  .object({
    reason: z.string().trim().min(1).max(1000),
    missingInformation: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  })
  .strict();

export interface AgentExecutionsRouterDependencies {
  services: ServiceContext;
}

/**
 * Execution-scoped authentication. The token is minted when the execution is
 * started and only its SHA-256 hash is stored, so the database never holds a
 * usable callback credential.
 */
function bearerToken(req: Request): string {
  const header = req.get('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    throw new AppError(401, 'unauthorized', 'Missing Bearer callback token');
  }
  const token = header.slice('Bearer '.length).trim();
  if (token.length === 0) {
    throw new AppError(401, 'unauthorized', 'Empty Bearer callback token');
  }
  return token;
}

export function createAgentExecutionsRouter(
  deps: AgentExecutionsRouterDependencies,
): Router {
  const router = Router();
  const { services } = deps;

  router.get('/agent-executions', validate({ query: ListQuery }), (req, res, next) => {
    try {
      const query = req.validated?.query as z.infer<typeof ListQuery>;
      const data = query.businessId
        ? services.executions.listForBusiness(query.businessId)
        : services.executions.listRecent(query.limit);
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/agent-executions/:id', validate({ params: IdParams }), (req, res, next) => {
    try {
      const { id } = req.validated?.params as z.infer<typeof IdParams>;
      res.json({ data: services.execution.detail(id) });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/agent-executions/:id/progress',
    validate({ params: IdParams, body: ProgressBody }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof ProgressBody>;
        services.execution.recordProgress(id, bearerToken(req), {
          message: body.message,
          payload: body.payload,
        });
        res.status(202).json({ data: { accepted: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/agent-executions/:id/complete',
    validate({ params: IdParams, body: CompleteBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof CompleteBody>;

        const result: AgentExecutionResult = {
          executionId: id,
          status: body.status,
          summary: body.summary,
          output: body.output,
          artifacts: body.artifacts,
          error: body.error,
        };

        const data = await services.execution.complete(id, bearerToken(req), result);
        res.json({ data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/agent-executions/:id/failure',
    validate({ params: IdParams, body: FailureBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof FailureBody>;

        const data = await services.execution.complete(id, bearerToken(req), {
          executionId: id,
          status: 'failed',
          error: { code: body.code, message: body.message },
        });
        res.json({ data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/agent-executions/:id/review',
    validate({ params: IdParams, body: ReviewBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof ReviewBody>;
        const accepted = await services.execution.requestReview(id, bearerToken(req), {
          reason: body.reason,
          missingInformation: body.missingInformation ?? [],
        });
        res.json({ data: { awaitingReview: accepted } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/agent-executions/:id/cancel',
    validate({ params: IdParams, body: CancelBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof CancelBody>;
        const cancelled = await services.execution.cancel(id, body.reason);
        res.json({ data: { cancelled } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
