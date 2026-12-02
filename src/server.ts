import { createApp } from './app.js';
import { env } from './config/env.js';
import { createDatabase } from './database/client.js';
import { runMigrations } from './database/migrate.js';
import { createProvidersFromEnv } from './providers/from-env.js';
import { createRedisHealthProbe } from './queues/connection.js';
import { createQueueDriver } from './queues/index.js';
import { startBackgroundLoops } from './services/background.js';
import { createServiceContext, defaultWorkspaceRoot } from './services/context.js';
import { createLogger } from './utils/logger.js';

const VERSION = '0.1.0';

const logger = createLogger('server');

const db = createDatabase(env.DATABASE_URL);
runMigrations(db);
logger.info({ path: env.DATABASE_URL }, 'database ready');

const driver = createQueueDriver(db);
logger.info({ driver: driver.name }, 'queue ready');

// Provider selection is the one place simulation and production can diverge.
// In production, a missing real adapter throws instead of falling back.
const providers = createProvidersFromEnv(env, { logger: createLogger });
logger.info(
  {
    mode: providers.mode,
    messaging: providers.messaging.meta.name,
    classification: providers.classification.meta.name,
    deployment: providers.deployment.meta.name,
    agentRunner: providers.agentRunner.meta.name,
  },
  'providers ready',
);

const services = createServiceContext({
  db,
  driver,
  providers,
  workspaceRoot: defaultWorkspaceRoot(env.DATA_DIR),
  callbackBaseUrl: env.AGENT_CALLBACK_BASE_URL ?? `http://127.0.0.1:${env.PORT}`,
  ...(env.PREVIEW_MESSAGE_TEMPLATE
    ? { previewMessageBody: env.PREVIEW_MESSAGE_TEMPLATE }
    : {}),
});

// Reconcile executions a previous process left unfinished before any worker or
// new job can start. A live supervisor is left alone; a dead one is reaped.
const reconciliation = await services.execution.reconcileOnStartup();
logger.info(reconciliation, 'execution reconciliation complete');

const stopBackgroundLoops = startBackgroundLoops(services, logger);

// Redis is only probed when the BullMQ driver is actually selected. Probing it
// under the SQLite driver would report a failure for a dependency we do not use.
const redis = env.QUEUE_DRIVER === 'bullmq' ? createRedisHealthProbe() : undefined;

const startedAt = new Date();
const app = createApp({
  db,
  redis,
  queue: { driver: driver.name, status: 'up' },
  logger,
  version: VERSION,
  startedAt,
  services,
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, mode: env.APP_MODE }, 'auto-reach listening');
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');

  stopBackgroundLoops();
  server.close();
  await redis?.close();
  await driver.close();
  db.close();

  process.exit(0);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
