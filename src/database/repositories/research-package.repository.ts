import { desc, eq } from 'drizzle-orm';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { researchPackages, type ResearchPackageRow } from '../schema/index.js';

export interface SaveResearchPackageInput {
  businessId: string;
  pipelineRunId: string;
  executionId: string | null;
  status: 'complete' | 'partial';
  provider: string;
  artifactPath: string;
  notesPath: string;
  package: Record<string, unknown>;
  missingInformation: string[];
  simulated: boolean;
  now?: Date;
}

/**
 * Structured research results.
 *
 * The validated JSON also stays on disk, but the database row is what the API
 * serves and what a later stage references. A duplicate completion callback
 * updates the same row instead of creating a second research result for the
 * same run.
 */
export class ResearchPackageRepository {
  constructor(private readonly db: DatabaseHandle) {}

  save(input: SaveResearchPackageInput): ResearchPackageRow {
    const now = input.now ?? new Date();
    return this.db.orm
      .insert(researchPackages)
      .values({
        id: ids.researchPackage(),
        businessId: input.businessId,
        pipelineRunId: input.pipelineRunId,
        executionId: input.executionId,
        status: input.status,
        provider: input.provider,
        artifactPath: input.artifactPath,
        notesPath: input.notesPath,
        package: input.package,
        missingInformation: input.missingInformation,
        simulated: input.simulated,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: researchPackages.pipelineRunId,
        set: {
          executionId: input.executionId,
          status: input.status,
          provider: input.provider,
          artifactPath: input.artifactPath,
          notesPath: input.notesPath,
          package: input.package,
          missingInformation: input.missingInformation,
          simulated: input.simulated,
          updatedAt: now,
        },
      })
      .returning()
      .get();
  }

  findLatestForBusiness(businessId: string): ResearchPackageRow | null {
    return (
      this.db.orm
        .select()
        .from(researchPackages)
        .where(eq(researchPackages.businessId, businessId))
        .orderBy(desc(researchPackages.createdAt))
        .limit(1)
        .get() ?? null
    );
  }

  findByRun(pipelineRunId: string): ResearchPackageRow | null {
    return (
      this.db.orm
        .select()
        .from(researchPackages)
        .where(eq(researchPackages.pipelineRunId, pipelineRunId))
        .get() ?? null
    );
  }
}
