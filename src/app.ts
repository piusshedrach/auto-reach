import { join } from 'node:path';
import express, { type Express } from 'express';
import { createAgentExecutionsRouter } from './api/agent-executions.router.js';
import { createBusinessesRouter } from './api/businesses.router.js';
import { createHealthRouter, type HealthDependencies } from './api/health.router.js';
import { createImportsRouter } from './api/imports.router.js';
import { createOutreachRouter } from './api/outreach.router.js';
import { createPipelineRunsRouter } from './api/pipeline-runs.router.js';
import { createSimulationRouter } from './api/simulation.router.js';
import { env } from './config/env.js';
import { BusinessRepository } from './database/repositories/business.repository.js';
import { EventRepository } from './database/repositories/event.repository.js';
import { ImportRepository } from './database/repositories/import.repository.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import type { ServiceContext } from './services/context.js';
import { ImportService } from './services/import/import.service.js';
import { WorkspaceService } from './services/workspace.service.js';
import type { Logger } from './utils/logger.js';

export interface AppDependencies extends HealthDependencies {
  logger: Logger;
  /** Root for per-business workspaces. Defaults to `<DATA_DIR>/businesses`. */
  workspaceRoot?: string;
  /**
   * Fully wired workflow services. When omitted, only the Phase 1/2 routes are
   * mounted, which keeps the older API tests focused and fast.
   */
  services?: ServiceContext;
}

/**
 * Build the Express application.
 *
 * Deliberately separate from `server.ts`: the app can be constructed with an
 * in-memory database and a temporary workspace root, so API tests never start a
 * listener, touch `data/`, or run a background worker (plan §5.1).
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  const businesses = deps.services?.businesses ?? new BusinessRepository(deps.db);
  const imports = deps.services?.imports ?? new ImportRepository(deps.db);
  const events = deps.services?.events ?? new EventRepository(deps.db);
  const workspace =
    deps.services?.workspace ??
    new WorkspaceService(deps.workspaceRoot ?? join(env.DATA_DIR, 'businesses'));
  const importService = new ImportService({ businesses, imports, workspace });

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use(createHealthRouter(deps));
  app.use('/api', createImportsRouter({ service: importService, imports }));
  app.use('/api', createBusinessesRouter({ businesses, events }));

  if (deps.services) {
    app.use(
      '/api',
      createOutreachRouter({
        outreach: deps.services.outreach,
        businesses,
        conversations: deps.services.conversations,
        messages: deps.services.messages,
        deployments: deps.services.deployments,
        tasks: deps.services.tasks,
        simulated: deps.services.simulated,
      }),
    );
    app.use('/api', createSimulationRouter({ services: deps.services }));
    app.use('/api', createAgentExecutionsRouter({ services: deps.services }));
    app.use('/api', createPipelineRunsRouter({ services: deps.services }));
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));

  return app;
}
