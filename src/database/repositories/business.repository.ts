import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { BusinessStatus } from '../../domain/lifecycle.js';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { businesses, events, type BusinessRow, type NewBusinessRow } from '../schema/index.js';

export interface CreateBusinessInput {
  /** Supply the id when the caller has already created the workspace for it. */
  id?: string;
  name: string;
  phone: string;
  email?: string | null;
  website?: string | null;
  location?: string | null;
  category?: string | null;
  importId?: string | null;
  workspacePath: string;
  status?: BusinessStatus;
  followUpDueAt?: Date | null;
}

export interface ListBusinessesFilter {
  status?: BusinessStatus;
  category?: string;
  importId?: string;
  limit?: number;
  offset?: number;
}

/** Only the lifecycle service may call this. See `BusinessLifecycleService`. */
export interface StatusChange {
  status: BusinessStatus;
  resumeState: BusinessStatus | null;
}

export class BusinessRepository {
  constructor(private readonly db: DatabaseHandle) {}

  private buildRow(input: CreateBusinessInput): { row: NewBusinessRow; now: Date } {
    const now = new Date();
    const row: NewBusinessRow = {
      id: input.id ?? ids.business(),
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      website: input.website ?? null,
      location: input.location ?? null,
      category: input.category ?? null,
      status: input.status ?? 'imported',
      resumeState: null,
      followUpDueAt: input.followUpDueAt ?? null,
      importId: input.importId ?? null,
      workspacePath: input.workspacePath,
      createdAt: now,
      updatedAt: now,
    };

    return { row, now };
  }

  create(input: CreateBusinessInput): BusinessRow {
    return this.db.orm.insert(businesses).values(this.buildRow(input).row).returning().get();
  }

  /**
   * Insert the business and its first history event in one transaction.
   *
   * A business that exists with no record of where it came from is exactly the
   * kind of gap the plan's audit requirements forbid, so creation and the
   * `business.imported` event commit together or not at all.
   */
  createWithEvent(
    input: CreateBusinessInput,
    eventType: string,
    payload: Record<string, unknown> = {},
  ): BusinessRow {
    const { row, now } = this.buildRow(input);

    return this.db.orm.transaction((tx) => {
      const inserted = tx.insert(businesses).values(row).returning().get();

      tx.insert(events)
        .values({
          id: ids.event(),
          businessId: inserted.id,
          type: eventType,
          payload,
          createdAt: now,
        })
        .run();

      return inserted;
    });
  }

  getById(id: string): BusinessRow | null {
    const row = this.db.orm.select().from(businesses).where(eq(businesses.id, id)).get();
    return row ?? null;
  }

  getByIdOrThrow(id: string): BusinessRow {
    const row = this.getById(id);
    if (!row) throw new NotFoundError('Business', id);
    return row;
  }

  /**
   * Duplicate detection, not enforcement: two genuinely different businesses may
   * share a phone number, so this returns all matches rather than assuming one.
   */
  findByPhone(phone: string): BusinessRow[] {
    return this.db.orm.select().from(businesses).where(eq(businesses.phone, phone)).all();
  }

  list(filter: ListBusinessesFilter = {}): BusinessRow[] {
    const conditions: SQL[] = [];
    if (filter.status) conditions.push(eq(businesses.status, filter.status));
    if (filter.category) conditions.push(eq(businesses.category, filter.category));
    if (filter.importId) conditions.push(eq(businesses.importId, filter.importId));

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    return this.db.orm
      .select()
      .from(businesses)
      .where(where)
      .orderBy(desc(businesses.createdAt))
      .limit(filter.limit ?? 100)
      .offset(filter.offset ?? 0)
      .all();
  }

  update(
    id: string,
    patch: Partial<Omit<NewBusinessRow, 'id' | 'createdAt'>>,
  ): BusinessRow {
    const updated = this.db.orm
      .update(businesses)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(businesses.id, id))
      .returning()
      .get();

    if (!updated) throw new NotFoundError('Business', id);
    return updated;
  }

  /**
   * The only write path for `status` / `resume_state`. Called by
   * `BusinessLifecycleService` after a transition has been validated; workers
   * and agents must go through that service instead.
   */
  applyStatusChange(id: string, change: StatusChange): BusinessRow {
    return this.update(id, {
      status: change.status,
      resumeState: change.resumeState,
    });
  }
}
