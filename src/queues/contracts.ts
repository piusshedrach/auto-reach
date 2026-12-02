import type { QueueName } from '../config/queues.js';

/**
 * The queue seam.
 *
 * Workflow code talks to this interface, never to a transport. Two drivers
 * exist or will: `sqlite` (default — no daemon, transactional with business
 * state) and `bullmq` (requires Redis). Swapping drivers must never require a
 * change outside this folder.
 */

export interface EnqueueInput {
  /** Pre-generated task id. Omit to let the driver generate one. */
  id?: string;
  queue: QueueName;
  /** Job type, e.g. `send_outreach`. */
  name: string;
  businessId: string;
  /**
   * Deterministic key for the logical unit of work. A second enqueue with the
   * same key is a no-op. Build it with `idempotencyKey.*` from `domain/task.ts`.
   */
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  /** Higher runs first. */
  priority?: number;
  /** Earliest eligibility, in milliseconds from now. Used for timers/backoff. */
  delayMs?: number;
  maxAttempts?: number;
  /** Task ids that must succeed first. */
  dependsOn?: string[];
}

export interface EnqueueResult {
  id: string;
  /** `false` when the idempotency key already existed. */
  created: boolean;
}

export interface ClaimOptions {
  /** The logical queue this worker serves. */
  queue: QueueName;
  /** Stable identity for the worker process. */
  workerId: string;
  /** How long the claim is valid before another worker may take it. */
  leaseMs: number;
  /** Maximum jobs to claim in one call. */
  limit?: number;
}

export interface ClaimedJob {
  id: string;
  queue: QueueName;
  name: string;
  businessId: string;
  payload: Record<string, unknown>;
  /** Attempts consumed including this one. */
  attemptsMade: number;
  maxAttempts: number;
  /** Proof of ownership. Required by `complete`, `fail`, and `heartbeat`. */
  leaseToken: string;
}

export interface JobFailure {
  code: string;
  message: string;
  /** `false` sends the job straight to `dead`. Defaults to `true`. */
  retryable?: boolean;
  detail?: string | null;
}

export type FailureOutcome = 'retry' | 'dead' | 'lost';

export interface QueueDriver {
  readonly name: 'sqlite' | 'bullmq';
  enqueue(input: EnqueueInput): Promise<EnqueueResult>;
  claim(options: ClaimOptions): Promise<ClaimedJob[]>;
  /** Returns `false` if the lease was lost or already completed. */
  complete(jobId: string, leaseToken: string, output?: unknown): Promise<boolean>;
  fail(jobId: string, leaseToken: string, failure: JobFailure): Promise<FailureOutcome>;
  heartbeat(jobId: string, leaseToken: string, leaseMs: number): Promise<boolean>;
  /** Return expired claims to `pending`. Returns how many were reclaimed. */
  reapExpiredLeases(): Promise<number>;
  close(): Promise<void>;
}

export class LeaseLostError extends Error {
  constructor(jobId: string) {
    super(`Lease lost for job '${jobId}' — another worker may own it`);
    this.name = 'LeaseLostError';
  }
}
