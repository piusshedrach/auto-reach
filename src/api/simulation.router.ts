import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { validate } from '../middleware/validate.js';
import type { ServiceContext } from '../services/context.js';

const InboundBody = z
  .object({
    fromPhone: z.string().trim().min(1).max(40),
    text: z.string().min(1).max(4096),
    providerMessageId: z.string().trim().min(1).max(200).optional(),
    messageType: z.enum(['text', 'image', 'document', 'audio', 'other']).optional(),
    scenario: z.string().trim().min(1).max(100).optional(),
    receivedAt: z.string().datetime().optional(),
  })
  .strict();

const UnmatchedQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export interface SimulationRouterDependencies {
  services: ServiceContext;
}

/**
 * Simulation-only control surface.
 *
 * Mounted unconditionally, but every route refuses to run outside simulation
 * mode. This is deliberate: the endpoint existing in a production build must
 * not be enough to inject a fake inbound message.
 */
export function createSimulationRouter(deps: SimulationRouterDependencies): Router {
  const router = Router();
  const { services } = deps;

  const assertSimulation = (): void => {
    if (!services.simulated || services.providers.mode !== 'simulation') {
      throw new AppError(
        403,
        'simulation_only',
        'This endpoint is only available when APP_MODE=simulation',
      );
    }
  };

  router.get('/simulation/status', async (_req, res, next) => {
    try {
      assertSimulation();
      const connection = await services.providers.messaging.getConnectionStatus();
      const running = services.executions.listByStatus(['queued', 'running']).length;
      const timedOut = services.executions.listByStatus(['timed_out']).length;

      res.json({
        data: {
          mode: services.providers.mode,
          simulated: services.simulated,
          providers: {
            messaging: { ...services.providers.messaging.meta, connection },
            classification: services.providers.classification.meta,
            agentRunner: services.providers.agentRunner.meta,
            deployment: services.providers.deployment.meta,
          },
          tasks: services.tasks.countByStatus(),
          outbox: { pending: services.outbox.pendingCount() },
          executions: { active: running, timedOut },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/simulation/inbound', validate({ body: InboundBody }), async (req, res, next) => {
    try {
      assertSimulation();
      const body = req.validated?.body as z.infer<typeof InboundBody>;

      const result = await services.inbound.handleInbound({
        provider: services.providers.messaging.meta.name,
        providerMessageId: body.providerMessageId ?? `wamid.sim.in.${randomUUID()}`,
        fromPhone: body.fromPhone,
        text: body.text,
        messageType: body.messageType ?? 'text',
        receivedAt: body.receivedAt ? new Date(body.receivedAt) : new Date(),
        simulated: true,
        scenario: body.scenario,
      });

      res.status(result.status === 'duplicate' ? 200 : 202).json({ data: result, simulated: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/messages/unmatched', validate({ query: UnmatchedQuery }), (req, res, next) => {
    try {
      const { limit } = req.validated?.query as z.infer<typeof UnmatchedQuery>;
      res.json({ data: services.messages.listUnmatched(limit) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
