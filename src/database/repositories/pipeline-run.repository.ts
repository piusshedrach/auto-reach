import { desc, eq } from 'drizzle-orm';
import type { PipelineRunStatus } from '../../domain/lifecycle.js';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import {
  pipelineRuns,
  type NewPipelineRunRow,
  type PipelineRunRow,
} from '../schema/index.js';

export interface CreatePipelineRunInput {
  businessId: string;
  generationVersion?: number;
  maxStageAttempts?: number;
  simulated: boolean;
  scenario?: string | null;
  now?: Date;
}

export class PipelineRunRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreatePipelineRunInput): PipelineRunRow {
    const now = input.now ?? new Date();
    const row: NewPipelineRunRow = {
      id: ids.pipelineRun(),
      businessId: input.businessId,
      status: 'queued',
      generationVersion: input.generationVersion ?? 1,
      stageAttempts: 0,
      maxStageAttempts: input.maxStageAttempts ?? 3,
      currentStage: null,
      simulated: input.simulated,
      scenario: input.scenario ?? null,
      createdAt: now,
      updatedAt: now,
    };
    return this.db.orm.insert(pipelineRuns).values(row).returning().get();
  }

  findById(id: string): PipelineRunRow | null {
    return this.db.orm.select().from(pipelineRuns).where(eq(pipelineRuns.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): PipelineRunRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Pipeline run', id);
    return row;
  }

  findLatestForBusiness(businessId: string): PipelineRunRow | null {
    return (
      this.db.orm
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.businessId, businessId))
        .orderBy(desc(pipelineRuns.createdAt))
        .get() ?? null
    );
  }

  listByStatus(status: PipelineRunStatus, limit = 100): PipelineRunRow[] {
    return this.db.orm
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.status, status))
      .limit(limit)
      .all();
  }

  update(
    id: string,
    patch: Partial<Omit<NewPipelineRunRow, 'id' | 'createdAt'>>,
    now = new Date(),
  ): PipelineRunRow {
    const updated = this.db.orm
      .update(pipelineRuns)
      .set({ ...patch, updatedAt: now })
      .where(eq(pipelineRuns.id, id))
      .returning()
      .get();
    if (!updated) throw new NotFoundError('Pipeline run', id);
    return updated;
  }
}
