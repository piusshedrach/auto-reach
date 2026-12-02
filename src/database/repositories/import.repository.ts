import { desc, eq } from 'drizzle-orm';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { imports, type ImportRow } from '../schema/index.js';

export type ImportStatus = 'pending' | 'completed' | 'completed_with_errors' | 'failed';

export interface FinishImportInput {
  status: ImportStatus;
  totalRows: number;
  successfulRows: number;
  failedRows: number;
  /** The failure subset of `report`, kept for cheap querying. */
  errors: unknown[];
  /** Every row outcome, including successes. */
  report: unknown[];
}

export class ImportRepository {
  constructor(private readonly db: DatabaseHandle) {}

  /**
   * Written before any row is processed, so a crash mid-import leaves a visible
   * `pending` record rather than a silent partial import.
   */
  create(filename: string): ImportRow {
    return this.db.orm
      .insert(imports)
      .values({ id: ids.import(), filename, status: 'pending' })
      .returning()
      .get();
  }

  finish(id: string, input: FinishImportInput): ImportRow {
    const updated = this.db.orm
      .update(imports)
      .set({
        status: input.status,
        totalRows: input.totalRows,
        successfulRows: input.successfulRows,
        failedRows: input.failedRows,
        errors: input.errors,
        report: input.report,
      })
      .where(eq(imports.id, id))
      .returning()
      .get();

    if (!updated) throw new NotFoundError('Import', id);
    return updated;
  }

  getById(id: string): ImportRow | null {
    return this.db.orm.select().from(imports).where(eq(imports.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): ImportRow {
    const row = this.getById(id);
    if (!row) throw new NotFoundError('Import', id);
    return row;
  }

  list(limit = 50, offset = 0): ImportRow[] {
    return this.db.orm
      .select()
      .from(imports)
      .orderBy(desc(imports.createdAt))
      .limit(limit)
      .offset(offset)
      .all();
  }
}
