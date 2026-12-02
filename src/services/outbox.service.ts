import { TASK_QUEUE } from '../config/queues.js';
import type { OutboxRepository } from '../database/repositories/outbox.repository.js';
import type { TaskType } from '../domain/task.js';
import type { EnqueueInput, QueueDriver } from '../queues/contracts.js';
import { deterministicId } from '../utils/hash.js';

export interface TaskPublication {
  type: TaskType;
  businessId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  priority?: number;
  delayMs?: number;
  maxAttempts?: number;
  dependsOn?: string[];
}

export interface PublishedTask {
  outboxId: string;
  taskId: string;
}

export interface FlushResult {
  published: number;
  failed: number;
}

/**
 * Writes work intent to the outbox, then lets a dispatcher hand it to the queue.
 *
 * The task id is derived from the idempotency key, so the caller knows the id
 * before dispatch and a redelivered outbox row addresses the same task.
 */
export class OutboxService {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly driver: QueueDriver,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  publishTask(input: TaskPublication): PublishedTask {
    const taskId = deterministicId('tsk', input.idempotencyKey);

    const enqueueInput: EnqueueInput = {
      id: taskId,
      queue: TASK_QUEUE[input.type],
      name: input.type,
      businessId: input.businessId,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload,
      priority: input.priority,
      delayMs: input.delayMs,
      maxAttempts: input.maxAttempts,
      dependsOn: input.dependsOn,
    };

    const row = this.outbox.publish({
      topic: 'task.enqueue',
      payload: enqueueInput as unknown as Record<string, unknown>,
    });

    return { outboxId: row.id, taskId };
  }

  /**
   * Hand pending rows to the queue. The queue's idempotency key makes a repeated
   * publication harmless, so a crash after `enqueue` but before `markPublished`
   * cannot create duplicate work.
   */
  async flush(limit = 100): Promise<FlushResult> {
    const rows = this.outbox.listPending(limit);
    let published = 0;
    let failed = 0;

    for (const row of rows) {
      try {
        const input = row.payload as unknown as EnqueueInput;
        if (!input || typeof input !== 'object' || !input.idempotencyKey) {
          throw new Error(`Outbox row ${row.id} has no valid task payload`);
        }
        await this.driver.enqueue(input);
        this.outbox.markPublished(row.id, this.clock());
        published += 1;
      } catch (err) {
        failed += 1;
        const retryAt = new Date(this.clock().getTime() + 5_000);
        this.outbox.markFailed(
          row.id,
          { message: err instanceof Error ? err.message : String(err) },
          retryAt,
        );
      }
    }

    return { published, failed };
  }

  pendingCount(): number {
    return this.outbox.countPending();
  }
}
