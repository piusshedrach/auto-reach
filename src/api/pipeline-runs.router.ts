import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import type { ServiceContext } from '../services/context.js';

const IdParams = z.object({ id: z.string().min(1) });

const CancelBody = z
  .object({
    reason: z.string().trim().min(1).max(500).default('cancelled_by_operator'),
  })
  .strict()
  .default({ reason: 'cancelled_by_operator' });

const ResearchReviewBody = z
  .object({
    decision: z.enum(['approve', 'reject', 'retry']),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

export interface PipelineRunsRouterDependencies {
  services: ServiceContext;
}

export function createPipelineRunsRouter(deps: PipelineRunsRouterDependencies): Router {
  const router = Router();
  const { services } = deps;

  const detail = (runId: string) => {
    const run = services.pipelineRuns.getByIdOrThrow(runId);
    return {
      run,
      research: services.researchPackages.findByRun(runId),
      executions: services.executions.listForBusiness(run.businessId),
      deployments: services.deployments.listForBusiness(run.businessId),
      tasks: services.tasks.listForBusiness(run.businessId),
      // Persisted review decisions, newest first (plan §15.5).
      reviews: services.events
        .listForBusiness(run.businessId)
        .filter(
          (event) =>
            event.type === 'review.decision' &&
            (event.payload as Record<string, unknown> | null)?.runId === runId,
        ),
    };
  };

  router.get('/pipeline-runs/:id', validate({ params: IdParams }), (req, res, next) => {
    try {
      const { id } = req.validated?.params as z.infer<typeof IdParams>;
      res.json({ data: detail(id) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/businesses/:id/pipeline', validate({ params: IdParams }), (req, res, next) => {
    try {
      const { id } = req.validated?.params as z.infer<typeof IdParams>;
      services.businesses.getByIdOrThrow(id);
      const run = services.pipelineRuns.findLatestForBusiness(id);
      res.json({ data: run ? detail(run.id) : null });
    } catch (err) {
      next(err);
    }
  });

  router.get('/businesses/:id/research', validate({ params: IdParams }), (req, res, next) => {
    try {
      const { id } = req.validated?.params as z.infer<typeof IdParams>;
      services.businesses.getByIdOrThrow(id);
      res.json({ data: services.researchPackages.findLatestForBusiness(id) });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/pipeline-runs/:id/review',
    validate({ params: IdParams, body: ResearchReviewBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof ResearchReviewBody>;

        if (body.decision === 'approve') {
          await services.pipeline.approveResearch(id, body.note);
        } else if (body.decision === 'retry') {
          await services.pipeline.retryResearch(id, body.note ?? 'another attempt requested');
        } else {
          await services.pipeline.rejectResearch(
            id,
            body.note ?? 'research rejected by operator',
          );
        }

        res.json({ data: detail(id) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/pipeline-runs/:id/cancel',
    validate({ params: IdParams, body: CancelBody }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof CancelBody>;
        services.pipeline.cancel(id, body.reason);
        res.json({ data: services.pipelineRuns.getByIdOrThrow(id) });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
