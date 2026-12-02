import { Redis, type RedisOptions } from 'ioredis';
import { env } from '../config/env.js';

/** Base connection options shared by BullMQ and the health probe. */
export function redisOptions(): RedisOptions {
  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
  };
}

/**
 * BullMQ requires `maxRetriesPerRequest: null` on worker connections, otherwise
 * blocking commands are aborted mid-poll.
 *
 * Deliberately unannotated: BullMQ ships its own `RedisOptions` type which is
 * structurally incompatible with ioredis's, so annotating this as
 * `ioredis.RedisOptions` produces a false type error at every call site.
 */
export function bullConnectionOptions() {
  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
    maxRetriesPerRequest: null,
  };
}

export interface RedisHealthProbe {
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * A probe that never throws and never retries forever. Redis being down must
 * degrade the health endpoint, not crash startup — the plan allows the
 * application to report a dependency as down rather than fail to boot.
 */
export function createRedisHealthProbe(): RedisHealthProbe {
  const client = new Redis({
    ...redisOptions(),
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    connectTimeout: 1_500,
  });

  // ioredis emits 'error' for connection failures; without a listener Node
  // treats it as an unhandled error event.
  client.on('error', () => undefined);

  return {
    async ping(): Promise<boolean> {
      try {
        if (client.status === 'wait') {
          await client.connect();
        }
        if (client.status !== 'ready') {
          return false;
        }
        return (await client.ping()) === 'PONG';
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      try {
        client.disconnect();
      } catch {
        /* already closed */
      }
    },
  };
}
