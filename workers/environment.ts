import type { QueueName } from '../src/config/queues.js';
import { env } from '../src/config/env.js';
import { createDatabase, type DatabaseHandle } from '../src/database/client.js';
import { runMigrations } from '../src/database/migrate.js';
import { createProvidersFromEnv } from '../src/providers/from-env.js';
import type { QueueDriver } from '../src/queues/contracts.js';
import { createQueueDriver } from '../src/queues/index.js';
import { startBackgroundLoops } from '../src/services/background.js';
import {
  createServiceContext,
  defaultWorkspaceRoot,
  type ServiceContext,
} from '../src/services/context.js';
import { createLogger } from '../src/utils/logger.js';
import { startWorker, type WorkerOptions, type WorkerRuntime } from './_shared.js';
import { createProcessor } from './processors.js';

export interface WorkerEnvironment {
  db: DatabaseHandle;
  driver: QueueDriver;
  ctx: ServiceContext;
}

/**
 * Open the resources a worker needs and build the same service graph the HTTP
 * app uses. Injected resources are used as-is so tests can share an in-memory
 * database.
 */
export function createWorkerEnvironment(options: WorkerOptions = {}): WorkerEnvironment {
  const db = options.db ?? createDatabase(env.DATABASE_URL);
  if (!options.db) runMigrations(db);

  const driver = options.driver ?? createQueueDriver(db);
  // Same composition root as the server: a worker must never build a different
  // bundle (for example a simulated deployment provider) than the API reports.
  const providers = createProvidersFromEnv(env, { logger: createLogger });

  const ctx = createServiceContext({
    db,
    driver,
    providers,
    workspaceRoot: defaultWorkspaceRoot(env.DATA_DIR),
    callbackBaseUrl: env.AGENT_CALLBACK_BASE_URL ?? `http://127.0.0.1:${env.PORT}`,
    ...(env.PREVIEW_MESSAGE_TEMPLATE
      ? { previewMessageBody: env.PREVIEW_MESSAGE_TEMPLATE }
      : {}),
  });

  return { db, driver, ctx };
}

/**
 * Queues whose processor waits for an external agent. The default 120 s lease
 * is shorter than a real research turn (launch, ad screens, model work), so a
 * reaped lease would re-run the stage with a second execution. The runner's
 * own timeout is 5 minutes; the lease leaves room for the completion write.
 */
const AGENT_QUEUES: readonly QueueName[] = ['research', 'development', 'deployment'];
const AGENT_QUEUE_LEASE_MS = 15 * 60 * 1000;

/**
 * Start one queue's worker with a fully wired service context.
 *
 * Background loops publish outbox rows that a previous flush missed and reap
 * agent executions whose process died. Both are idempotent, so running them in
 * more than one worker process is safe.
 */
export function startServiceWorker(
  queue: QueueName,
  options: WorkerOptions = {},
): WorkerRuntime {
  const { db, driver, ctx } = createWorkerEnvironment(options);
  const logger = createLogger(`worker:${queue}`);

  const runtime = startWorker(queue, createProcessor(queue, ctx), {
    ...options,
    leaseMs:
      options.leaseMs ?? (AGENT_QUEUES.includes(queue) ? AGENT_QUEUE_LEASE_MS : undefined),
    db,
    driver,
    closeOnStop: true,
  });

  const stopBackgroundLoops = startBackgroundLoops(ctx, logger);

  const stop = runtime.stop;
  runtime.stop = async (): Promise<void> => {
    stopBackgroundLoops();
    await stop();
  };

  return runtime;
}
