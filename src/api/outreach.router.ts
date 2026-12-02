import { Router } from 'express';
import { z } from 'zod';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { DeploymentRepository } from '../database/repositories/deployment.repository.js';
import type { MessageRepository } from '../database/repositories/message.repository.js';
import type { TaskRepository } from '../database/repositories/task.repository.js';
import { validate } from '../middleware/validate.js';
import type { OutreachService } from '../services/outreach.service.js';

const IdParams = z.object({ id: z.string().min(1) });

const OutreachBody = z
  .object({
    scenario: z.string().min(1).max(100).optional(),
  })
  .strict()
  .default({});

const OptOutBody = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .default({});

const MessagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export interface OutreachRouterDependencies {
  outreach: OutreachService;
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  deployments: DeploymentRepository;
  tasks: TaskRepository;
  simulated: boolean;
}

export function createOutreachRouter(deps: OutreachRouterDependencies): Router {
  const router = Router();

  router.post(
    '/businesses/:id/outreach',
    validate({ params: IdParams, body: OutreachBody }),
    async (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof OutreachBody>;
        const data = await deps.outreach.accept(id, body);
        res.status(202).json({ data, simulated: deps.simulated });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/businesses/:id/opt-out',
    validate({ params: IdParams, body: OptOutBody }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof OptOutBody>;
        const data = deps.outreach.optOut(id, body.reason);
        res.json({ data, simulated: deps.simulated });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/businesses/:id/conversation',
    validate({ params: IdParams }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        deps.businesses.getByIdOrThrow(id);
        const conversation = deps.conversations.findLatestForBusiness(id);
        res.json({
          data: conversation,
          messages: conversation ? deps.messages.listForConversation(conversation.id) : [],
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/conversations/:id/messages',
    validate({ params: IdParams, query: MessagesQuery }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const { limit } = req.validated?.query as z.infer<typeof MessagesQuery>;
        deps.conversations.getByIdOrThrow(id);
        res.json({ data: deps.messages.listForConversation(id, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/businesses/:id/tasks',
    validate({ params: IdParams }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        deps.businesses.getByIdOrThrow(id);
        res.json({ data: deps.tasks.listForBusiness(id) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/businesses/:id/deployments',
    validate({ params: IdParams }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        deps.businesses.getByIdOrThrow(id);
        res.json({ data: deps.deployments.listForBusiness(id) });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
