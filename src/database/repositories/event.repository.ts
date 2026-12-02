import { desc, eq } from 'drizzle-orm';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { events, type EventRow } from '../schema/index.js';

/**
 * Read model for business history. Writes happen inside the service that owns
 * the change (lifecycle transitions, imports), so history and state commit
 * together and cannot diverge.
 */
export class EventRepository {
  constructor(private readonly db: DatabaseHandle) {}

  record(
    businessId: string,
    type: string,
    payload: Record<string, unknown> = {},
    at = new Date(),
  ): EventRow {
    return this.db.orm
      .insert(events)
      .values({
        id: ids.event(),
        businessId,
        type,
        payload,
        createdAt: at,
      })
      .returning()
      .get();
  }

  listForBusiness(businessId: string, limit = 100): EventRow[] {
    return this.db.orm
      .select()
      .from(events)
      .where(eq(events.businessId, businessId))
      .orderBy(desc(events.createdAt))
      .limit(limit)
      .all();
  }
}
