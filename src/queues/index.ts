import { env } from '../config/env.js';
import type { DatabaseHandle } from '../database/client.js';
import type { QueueDriver } from './contracts.js';
import { SqliteQueueDriver } from './drivers/sqlite.driver.js';

export * from './contracts.js';

/**
 * Build the queue driver selected by `QUEUE_DRIVER`.
 *
 * The BullMQ driver is retained in `./definitions.ts` and `./producers.ts` but
 * is not yet adapted to this interface — it needs a reachable Redis, which this
 * environment does not have. Failing loudly beats silently falling back to
 * SQLite and pretending the configuration was honoured.
 */
export function createQueueDriver(db: DatabaseHandle): QueueDriver {
  if (env.QUEUE_DRIVER === 'bullmq') {
    throw new Error(
      'QUEUE_DRIVER=bullmq is not wired yet: implement BullMqQueueDriver against the ' +
        'QueueDriver interface and point it at a reachable Redis. ' +
        'Set QUEUE_DRIVER=sqlite to run without Redis.',
    );
  }

  return new SqliteQueueDriver(db);
}
