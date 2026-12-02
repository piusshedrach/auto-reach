import { and, desc, eq, inArray } from 'drizzle-orm';
import type { TaskStatus } from '../../domain/task.js';
import { NotFoundError } from '../../errors.js';
import type { DatabaseHandle } from '../client.js';
import { tasks, type TaskRow } from '../schema/index.js';

export class TaskRepository {
  constructor(private readonly db: DatabaseHandle) {}

  findById(id: string): TaskRow | null {
    return this.db.orm.select().from(tasks).where(eq(tasks.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): TaskRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Task', id);
    return row;
  }

  findByIdempotencyKey(key: string): TaskRow | null {
    return this.db.orm.select().from(tasks).where(eq(tasks.idempotencyKey, key)).get() ?? null;
  }

  listForBusiness(businessId: string, limit = 100): TaskRow[] {
    return this.db.orm
      .select()
      .from(tasks)
      .where(eq(tasks.businessId, businessId))
      .orderBy(desc(tasks.createdAt))
      .limit(limit)
      .all();
  }

  listByQueue(queue: string, statuses: readonly TaskStatus[] = [], limit = 100): TaskRow[] {
    const where =
      statuses.length > 0
        ? and(eq(tasks.queue, queue), inArray(tasks.status, [...statuses]))
        : eq(tasks.queue, queue);
    return this.db.orm.select().from(tasks).where(where).orderBy(desc(tasks.createdAt)).limit(limit).all();
  }

  /** Task counts by status. Diagnostics only; never used for workflow decisions. */
  countByStatus(): Record<string, number> {
    const rows = this.db.orm.select({ status: tasks.status }).from(tasks).all();
    const counts: Record<string, number> = {};
    for (const row of rows) {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    return counts;
  }

  /** Cancel every task for a business that has not started executing. */
  cancelPendingForBusiness(businessId: string, reason: string): number {
    const result = this.db.orm
      .update(tasks)
      .set({
        status: 'cancelled',
        lastError: { code: 'cancelled', message: reason, retryable: false, at: new Date().toISOString() },
        completedAt: new Date(),
      })
      .where(and(eq(tasks.businessId, businessId), inArray(tasks.status, ['pending', 'claimed'])))
      .run();
    return result.changes;
  }
}
