import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QUEUE_NAMES, type QueueName } from '../../src/config/queues.js';
import type { DatabaseHandle } from '../../src/database/client.js';
import type { BusinessRow } from '../../src/database/schema/index.js';
import type { BusinessStatus } from '../../src/domain/lifecycle.js';
import type {
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentProgressEvent,
  AgentRunner,
  ProviderBundle,
} from '../../src/providers/contracts.js';
import { createProviders } from '../../src/providers/registry.js';
import type { ClaimedJob } from '../../src/queues/contracts.js';
import { SqliteQueueDriver } from '../../src/queues/drivers/sqlite.driver.js';
import { createServiceContext, type ServiceContext } from '../../src/services/context.js';
import { createProcessor } from '../../workers/processors.js';
import { createTestDatabase } from './test-db.js';

export interface MutableClock {
  now: Date;
  readonly nowFn: () => Date;
  advance(ms: number): void;
  set(at: Date): void;
}

export function createClock(start = new Date('2026-01-01T09:00:00.000Z')): MutableClock {
  const clock: MutableClock = {
    now: start,
    nowFn: () => clock.now,
    advance(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    set(at: Date) {
      clock.now = at;
    },
  };
  return clock;
}

/** Records the callback request so a test can replay a completion. */
export class RecordingAgentRunner implements AgentRunner {
  readonly meta: AgentRunner['meta'];
  readonly requests: AgentExecutionRequest[] = [];

  constructor(private readonly inner: AgentRunner) {
    this.meta = inner.meta;
  }

  async execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult> {
    this.requests.push(request);
    return this.inner.execute(request, hooks);
  }

  async cancel(executionId: string): Promise<void> {
    return this.inner.cancel(executionId);
  }

  callbackToken(executionId: string): string | null {
    return this.requests.find((r) => r.executionId === executionId)?.callback.token ?? null;
  }
}

export interface HarnessOptions {
  /** Defaults to the real 30s backoff. Set to 0 to exhaust retries quickly. */
  backoffMs?: (attempts: number) => number;
  clock?: MutableClock;
  /** Operator copy for the preview message (`PREVIEW_MESSAGE_TEMPLATE`). */
  previewMessageBody?: string;
}

export interface WorkflowHarness {
  db: DatabaseHandle;
  driver: SqliteQueueDriver;
  providers: ProviderBundle;
  agentRunner: RecordingAgentRunner;
  ctx: ServiceContext;
  clock: MutableClock;
  workspaceRoot: string;

  seedBusiness(overrides?: Partial<SeedBusinessInput>): BusinessRow;
  drain(maxRounds?: number): Promise<number>;
  drainQueues(queues: readonly QueueName[], maxRounds?: number): Promise<number>;
  runNext(queue: QueueName): Promise<RunNextResult>;
  claimNext(queue: QueueName): Promise<ClaimedJob | null>;
  process(job: ClaimedJob): Promise<unknown>;
  cleanup(): Promise<void>;
}

export interface RunNextResult {
  processed: boolean;
  ok: boolean;
  output?: unknown;
  error?: unknown;
}

export interface SeedBusinessInput {
  name: string;
  phone: string;
  category: string | null;
  location: string | null;
  // The schema column is plain text; the seeded value must still be a valid
  // lifecycle status, because the repository and lifecycle service reject
  // anything else.
  status: BusinessStatus;
}

const DEFAULT_PHONE = '+2348031234567';

export function createHarness(options: HarnessOptions = {}): WorkflowHarness {
  const db = createTestDatabase();
  const clock = options.clock ?? createClock();
  const driver = new SqliteQueueDriver(db, {
    clock: clock.nowFn,
    backoffMs: options.backoffMs,
  });

  const simulated = createProviders({ mode: 'simulation', clock: clock.nowFn });
  const agentRunner = new RecordingAgentRunner(simulated.agentRunner);
  const providers: ProviderBundle = { ...simulated, agentRunner };

  // Unique per harness. Fixtures create the tree recursively, so the directory
  // does not need to exist before the first stage runs.
  const workspaceRoot = join(tmpdir(), `auto-reach-workflow-${randomUUID()}`);

  const ctx = createServiceContext({
    db,
    driver,
    providers,
    workspaceRoot,
    callbackBaseUrl: 'http://127.0.0.1:3000',
    clock: clock.nowFn,
    ...(options.previewMessageBody
      ? { previewMessageBody: options.previewMessageBody }
      : {}),
    followUpDelayMs: 24 * 60 * 60 * 1000,
    previewFollowUpDelayMs: 60 * 60 * 1000,
    retryDelayMs: 30_000,
    reconcileDelayMs: 5_000,
  });

  const harness: WorkflowHarness = {
    db,
    driver,
    providers,
    agentRunner,
    ctx,
    clock,
    workspaceRoot,

    seedBusiness(overrides = {}) {
      const input: SeedBusinessInput = {
        name: 'Acme Dental',
        phone: DEFAULT_PHONE,
        category: 'dental clinic',
        location: 'Lagos',
        status: 'imported',
        ...overrides,
      };
      const id = `biz_${Math.random().toString(36).slice(2, 18).padEnd(16, '0')}`;
      return ctx.businesses.create({
        id,
        name: input.name,
        phone: input.phone,
        category: input.category,
        location: input.location,
        workspacePath: ctx.workspace.relativePath(id),
        status: input.status,
      });
    },

    async claimNext(queue) {
      const jobs = await driver.claim({
        queue,
        workerId: 'test-worker',
        leaseMs: 60_000,
        limit: 1,
      });
      return jobs[0] ?? null;
    },

    async process(job) {
      return createProcessor(job.queue, ctx)(job);
    },

    async runNext(queue) {
      const job = await harness.claimNext(queue);
      if (!job) return { processed: false, ok: false };

      try {
        const output = await harness.process(job);
        await driver.complete(job.id, job.leaseToken, output);
        return { processed: true, ok: true, output };
      } catch (err) {
        await driver.fail(job.id, job.leaseToken, {
          code: 'processor_error',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        });
        return { processed: true, ok: false, error: err };
      }
    },

    async drainQueues(queues, maxRounds = 100) {
      let processed = 0;

      for (let round = 0; round < maxRounds; round += 1) {
        await ctx.outbox.flush();
        let progress = 0;

        for (const queue of queues) {
          for (;;) {
            const result = await harness.runNext(queue);
            if (!result.processed) break;
            processed += 1;
            progress += 1;
          }
        }

        if (progress === 0) return processed;
      }

      throw new Error('workflow did not settle within the round limit');
    },

    async drain(maxRounds = 100) {
      return harness.drainQueues(QUEUE_NAMES, maxRounds);
    },

    async cleanup() {
      db.close();
      await rm(workspaceRoot, { recursive: true, force: true });
    },
  };

  return harness;
}
