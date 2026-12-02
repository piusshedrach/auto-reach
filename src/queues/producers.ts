import type { Queue, JobsOptions } from 'bullmq';
import { DEFAULT_JOB_OPTIONS } from '../config/queues.js';

export interface EnqueueOptions {
  /**
   * Deterministic job id. BullMQ refuses a second job with the same id, which is
   * the queue-level half of the idempotency guarantee. Use
   * `idempotencyKey.*` from `src/domain/task.ts` to build it.
   */
  jobId?: string;
  delay?: number;
  priority?: number;
  attempts?: number;
}

/**
 * Enqueue one job. Callers must supply a `jobId` derived from the logical unit
 * of work — an auto-generated id makes retries look like new work.
 */
export async function enqueue(
  queue: Queue,
  name: string,
  data: Record<string, unknown>,
  options: EnqueueOptions = {},
): Promise<string> {
  const jobOptions: JobsOptions = {
    ...DEFAULT_JOB_OPTIONS,
    ...(options.jobId ? { jobId: options.jobId } : {}),
    ...(options.delay !== undefined ? { delay: options.delay } : {}),
    ...(options.priority !== undefined ? { priority: options.priority } : {}),
    ...(options.attempts !== undefined ? { attempts: options.attempts } : {}),
  };

  const job = await queue.add(name, data, jobOptions);
  return job.id ?? '';
}
