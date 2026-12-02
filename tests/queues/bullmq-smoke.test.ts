import { Queue, Worker } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { bullConnectionOptions, createRedisHealthProbe } from '../../src/queues/connection.js';

/**
 * Phase 1 acceptance requires "a test BullMQ job can be enqueued and processed".
 * Redis is not available in every environment, so this test reports as skipped
 * rather than failing the build — but it is skipped visibly, in the report.
 */
const probe = createRedisHealthProbe();
const redisAvailable = await probe.ping();
await probe.close();

const QUEUE = 'auto-reach-smoke-test';

describe('BullMQ smoke test', () => {
  it.runIf(redisAvailable)('enqueues and processes a job', async () => {
    const connection = bullConnectionOptions();
    const queue = new Queue(QUEUE, { connection });
    const worker = new Worker(
      QUEUE,
      async (job) => {
        const { value } = job.data as { value: number };
        return value * 2;
      },
      { connection },
    );

    try {
      const completed = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('job did not complete in 10s')), 10_000);
        worker.once('completed', (_job, result) => {
          clearTimeout(timer);
          resolve(result);
        });
        worker.once('failed', (_job, err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      await queue.add('double', { value: 21 }, { jobId: 'smoke-1' });

      await expect(completed).resolves.toBe(42);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
