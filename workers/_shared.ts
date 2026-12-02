import { hostname } from 'node:os';
import { env } from '../src/config/env.js';
import { QUEUE_SETTINGS, type QueueName } from '../src/config/queues.js';
import { createDatabase, type DatabaseHandle } from '../src/database/client.js';
import { runMigrations } from '../src/database/migrate.js';
import type { ClaimedJob, QueueDriver } from '../src/queues/contracts.js';
import { createQueueDriver } from '../src/queues/index.js';
import { createLogger } from '../src/utils/logger.js';

export type Processor = (job: ClaimedJob) => Promise<unknown>;

export interface WorkerOptions {
  pollIntervalMs?: number;
  leaseMs?: number;
  /** Inject a database handle (tests). Defaults to `DATABASE_URL`. */
  db?: DatabaseHandle;
  /** Inject a driver (tests). Defaults to the configured driver. */
  driver?: QueueDriver;
  /** Register SIGINT/SIGTERM handlers. Defaults to true for real workers. */
  handleSignals?: boolean;
  /**
   * Close the injected database and driver on stop. Defaults to whether this
   * call created them; service workers inject a shared pair and set this.
   */
  closeOnStop?: boolean;
}

export interface WorkerRuntime {
  driver: QueueDriver;
  db: DatabaseHandle;
  stop(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polling worker over the configured queue driver.
 *
 * Deliberately not event-driven: SQLite has no pub/sub, and at this scale a
 * 500 ms poll is cheaper than a notification system. The lease makes a crashed
 * worker's job reclaimable, so polling is safe rather than merely convenient.
 */
export function startWorker(
  queue: QueueName,
  processor: Processor,
  options: WorkerOptions = {},
): WorkerRuntime {
  const logger = createLogger(`worker:${queue}`);

  const ownsDb = options.db === undefined;
  const db = options.db ?? createDatabase(env.DATABASE_URL);
  if (ownsDb) runMigrations(db);

  const ownsDriver = options.driver === undefined;
  const driver = options.driver ?? createQueueDriver(db);

  const workerId = `${hostname()}-${process.pid}-${queue}`;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const leaseMs = options.leaseMs ?? 120_000;
  const concurrency = QUEUE_SETTINGS[queue].concurrency;
  const handleSignals = options.handleSignals ?? ownsDriver;
  const closeOnStop = options.closeOnStop ?? ownsDb;

  let running = true;

  const runOne = async (job: ClaimedJob): Promise<void> => {
    const startedAt = Date.now();
    try {
      const output = await processor(job);
      const ok = await driver.complete(job.id, job.leaseToken, output);
      if (ok) {
        logger.info({ jobId: job.id, name: job.name, ms: Date.now() - startedAt }, 'job completed');
      } else {
        logger.warn({ jobId: job.id }, 'lease lost before completion; result discarded');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const outcome = await driver.fail(job.id, job.leaseToken, {
        code: 'processor_error',
        message,
        retryable: true,
      });
      logger.error({ jobId: job.id, name: job.name, outcome, err: message }, 'job failed');
    }
  };

  const loop = async (): Promise<void> => {
    while (running) {
      try {
        await driver.reapExpiredLeases();

        const jobs = await driver.claim({ queue, workerId, leaseMs, limit: concurrency });
        if (jobs.length === 0) {
          await sleep(pollIntervalMs);
          continue;
        }

        await Promise.all(jobs.map(runOne));
      } catch (err) {
        logger.error({ err: err instanceof Error ? err.message : String(err) }, 'poll failed');
        await sleep(pollIntervalMs);
      }
    }
  };

  loop().catch((err: unknown) => {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'worker loop crashed');
  });

  logger.info({ queue, workerId, concurrency, driver: driver.name }, 'worker started');

  const stop = async (): Promise<void> => {
    running = false;
    if (ownsDriver || closeOnStop) await driver.close();
    if (ownsDb || closeOnStop) db.close();
  };

  if (handleSignals) {
    const shutdown = (signal: string): void => {
      logger.info({ signal }, 'shutting down worker');
      void stop().then(() => process.exit(0));
    };

    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  }

  return { driver, db, stop };
}
