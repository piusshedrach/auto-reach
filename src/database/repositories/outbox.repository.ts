import { and, asc, eq, lte } from 'drizzle-orm';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { outbox, type OutboxRow } from '../schema/index.js';

export interface PublishOutboxInput {
  topic: string;
  payload: Record<string, unknown>;
  availableAt?: Date;
}

/**
 * Durable publication intent.
 *
 * A state change and its outbound work commit together in the outbox. The
 * dispatcher then hands each row to the queue, whose own idempotency key makes a
 * second publication a no-op. A crash between commit and dispatch therefore
 * loses nothing (plan §5.3).
 */
export class OutboxRepository {
  constructor(private readonly db: DatabaseHandle) {}

  publish(input: PublishOutboxInput): OutboxRow {
    return this.db.orm
      .insert(outbox)
      .values({
        id: ids.outbox(),
        topic: input.topic,
        payload: input.payload,
        status: 'pending',
        attempts: 0,
        availableAt: input.availableAt ?? new Date(),
        createdAt: new Date(),
      })
      .returning()
      .get();
  }

  listPending(limit = 100, now = new Date()): OutboxRow[] {
    return this.db.orm
      .select()
      .from(outbox)
      .where(and(eq(outbox.status, 'pending'), lte(outbox.availableAt, now)))
      .orderBy(asc(outbox.availableAt))
      .limit(limit)
      .all();
  }

  findById(id: string): OutboxRow | null {
    return this.db.orm.select().from(outbox).where(eq(outbox.id, id)).get() ?? null;
  }

  markPublished(id: string, at = new Date()): void {
    this.db.orm
      .update(outbox)
      .set({ status: 'published', publishedAt: at })
      .where(eq(outbox.id, id))
      .run();
  }

  markFailed(id: string, error: Record<string, unknown>, availableAt: Date): void {
    const row = this.findById(id);
    this.db.orm
      .update(outbox)
      .set({
        status: 'pending',
        attempts: (row?.attempts ?? 0) + 1,
        availableAt,
        payload: { ...(row?.payload ?? {}), lastError: error },
      })
      .where(eq(outbox.id, id))
      .run();
  }

  countPending(): number {
    const rows = this.db.orm
      .select({ id: outbox.id })
      .from(outbox)
      .where(eq(outbox.status, 'pending'))
      .all();
    return rows.length;
  }
}
