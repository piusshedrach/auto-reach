import { desc, eq } from 'drizzle-orm';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { deployments, type DeploymentRow } from '../schema/index.js';

export interface CreateDeploymentInput {
  businessId: string;
  taskId: string | null;
  provider: string;
  status: string;
  generationVersion: number;
  simulated: boolean;
  scenario?: string | null;
  externalDeploymentId?: string | null;
  url?: string | null;
  completedAt?: Date | null;
  now?: Date;
}

export class DeploymentRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateDeploymentInput): DeploymentRow {
    return this.db.orm
      .insert(deployments)
      .values({
        id: ids.deployment(),
        businessId: input.businessId,
        taskId: input.taskId,
        provider: input.provider,
        externalDeploymentId: input.externalDeploymentId ?? null,
        url: input.url ?? null,
        status: input.status,
        generationVersion: input.generationVersion,
        simulated: input.simulated,
        scenario: input.scenario ?? null,
        completedAt: input.completedAt ?? null,
        createdAt: input.now ?? new Date(),
      })
      .returning()
      .get();
  }

  findById(id: string): DeploymentRow | null {
    return this.db.orm.select().from(deployments).where(eq(deployments.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): DeploymentRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Deployment', id);
    return row;
  }

  findLatestForBusiness(businessId: string): DeploymentRow | null {
    return (
      this.db.orm
        .select()
        .from(deployments)
        .where(eq(deployments.businessId, businessId))
        .orderBy(desc(deployments.createdAt))
        .get() ?? null
    );
  }

  listForBusiness(businessId: string): DeploymentRow[] {
    return this.db.orm
      .select()
      .from(deployments)
      .where(eq(deployments.businessId, businessId))
      .orderBy(desc(deployments.createdAt))
      .all();
  }

  update(
    id: string,
    patch: Partial<Omit<DeploymentRow, 'id' | 'createdAt'>>,
  ): DeploymentRow {
    const updated = this.db.orm
      .update(deployments)
      .set(patch)
      .where(eq(deployments.id, id))
      .returning()
      .get();
    if (!updated) throw new NotFoundError('Deployment', id);
    return updated;
  }
}
