import { Router } from 'express';
import { env } from '../config/env.js';
import { pingDatabase, type DatabaseHandle } from '../database/client.js';
import type { RedisHealthProbe } from '../queues/connection.js';

export interface QueueHealth {
  driver: 'sqlite' | 'bullmq';
  status: 'up' | 'down';
}

export interface HealthDependencies {
  db: DatabaseHandle;
  version: string;
  startedAt: Date;
  queue: QueueHealth;
  /** Only present when the BullMQ driver is selected. */
  redis?: RedisHealthProbe;
}

/**
 * `GET /health`
 *
 * Reports dependency state without leaking configuration. The database and the
 * queue are required; Redis is only relevant when `QUEUE_DRIVER=bullmq`, and is
 * reported as `not_configured` otherwise rather than as a failure.
 */
export function createHealthRouter(deps: HealthDependencies): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    const database = pingDatabase(deps.db) ? 'up' : 'down';
    const queue = deps.queue.status;

    const redis = deps.redis ? ((await deps.redis.ping()) ? 'up' : 'down') : 'not_configured';

    const status =
      database === 'down' || queue === 'down'
        ? 'unhealthy'
        : redis === 'down'
          ? 'degraded'
          : 'ok';

    res.status(status === 'unhealthy' ? 503 : 200).json({
      status,
      version: deps.version,
      mode: env.APP_MODE,
      environment: env.NODE_ENV,
      uptimeSeconds: Math.max(0, Math.round((Date.now() - deps.startedAt.getTime()) / 1000)),
      dependencies: {
        database,
        queue: { driver: deps.queue.driver, status: queue },
        redis,
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
