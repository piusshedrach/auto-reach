import type { Logger } from '../utils/logger.js';
import type { ServiceContext } from './context.js';

export interface BackgroundLoopOptions {
  outboxIntervalMs?: number;
  reaperIntervalMs?: number;
}

/**
 * Two idempotent safety loops:
 *
 *  - Outbox flush: publishes rows a crash or a failed immediate flush left
 *    pending. The queue's idempotency key makes a second publication harmless.
 *  - Execution reaper: marks agents that died without a callback as
 *    `completion_missing` so the pipeline can retry or park the business.
 *
 * Both are safe to run in more than one process.
 */
export function startBackgroundLoops(
  ctx: ServiceContext,
  logger: Logger,
  options: BackgroundLoopOptions = {},
): () => void {
  const outboxIntervalMs = options.outboxIntervalMs ?? 2_000;
  const reaperIntervalMs = options.reaperIntervalMs ?? 60_000;

  const outboxTimer = setInterval(() => {
    void ctx.outbox.flush().catch((err: unknown) => {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'outbox flush failed',
      );
    });
  }, outboxIntervalMs);

  const reaperTimer = setInterval(() => {
    void ctx.execution.reapStale().catch((err: unknown) => {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'stale execution sweep failed',
      );
    });
  }, reaperIntervalMs);

  outboxTimer.unref();
  reaperTimer.unref();

  return () => {
    clearInterval(outboxTimer);
    clearInterval(reaperTimer);
  };
}
