import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import type { AgentExecutionStatus } from '../../domain/execution.js';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import {
  agentExecutionLogs,
  agentExecutions,
  type AgentExecutionLogRow,
  type AgentExecutionRow,
} from '../schema/index.js';

export interface CreateExecutionInput {
  taskId: string;
  businessId: string;
  agentType: string;
  provider: string;
  providerConfig?: Record<string, unknown> | null;
  workspacePath: string;
  simulated: boolean;
  scenario?: string | null;
  timeoutAt?: Date | null;
  now?: Date;
}

export class AgentExecutionRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateExecutionInput): AgentExecutionRow {
    const now = input.now ?? new Date();
    return this.db.orm
      .insert(agentExecutions)
      .values({
        id: ids.execution(),
        taskId: input.taskId,
        businessId: input.businessId,
        agentType: input.agentType,
        provider: input.provider,
        providerConfig: input.providerConfig ?? null,
        status: 'queued',
        workspacePath: input.workspacePath,
        simulated: input.simulated,
        scenario: input.scenario ?? null,
        timeoutAt: input.timeoutAt ?? null,
        createdAt: now,
      })
      .returning()
      .get();
  }

  findById(id: string): AgentExecutionRow | null {
    return this.db.orm.select().from(agentExecutions).where(eq(agentExecutions.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): AgentExecutionRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Agent execution', id);
    return row;
  }

  findByTask(taskId: string): AgentExecutionRow | null {
    return (
      this.db.orm
        .select()
        .from(agentExecutions)
        .where(eq(agentExecutions.taskId, taskId))
        .orderBy(desc(agentExecutions.createdAt))
        .get() ?? null
    );
  }

  listForBusiness(businessId: string): AgentExecutionRow[] {
    return this.db.orm
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.businessId, businessId))
      .orderBy(desc(agentExecutions.createdAt))
      .all();
  }

  listRecent(limit = 100): AgentExecutionRow[] {
    return this.db.orm
      .select()
      .from(agentExecutions)
      .orderBy(desc(agentExecutions.createdAt))
      .limit(limit)
      .all();
  }

  listByStatus(statuses: readonly AgentExecutionStatus[], limit = 100): AgentExecutionRow[] {
    return this.db.orm
      .select()
      .from(agentExecutions)
      .where(inArray(agentExecutions.status, [...statuses]))
      .limit(limit)
      .all();
  }

  listTimedOutCandidates(now: Date, limit = 100): AgentExecutionRow[] {
    return this.db.orm
      .select()
      .from(agentExecutions)
      .where(
        and(
          inArray(agentExecutions.status, ['queued', 'running']),
          lt(agentExecutions.timeoutAt, now),
        ),
      )
      .limit(limit)
      .all();
  }

  update(
    id: string,
    patch: Partial<Omit<AgentExecutionRow, 'id' | 'createdAt'>>,
  ): AgentExecutionRow {
    const updated = this.db.orm
      .update(agentExecutions)
      .set(patch)
      .where(eq(agentExecutions.id, id))
      .returning()
      .get();
    if (!updated) throw new NotFoundError('Agent execution', id);
    return updated;
  }

  appendLog(
    executionId: string,
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    payload?: Record<string, unknown>,
  ): AgentExecutionLogRow {
    return this.db.orm
      .insert(agentExecutionLogs)
      .values({
        id: ids.event(),
        executionId,
        level,
        message,
        payload: payload ?? null,
        createdAt: new Date(),
      })
      .returning()
      .get();
  }

  listLogs(executionId: string, limit = 200): AgentExecutionLogRow[] {
    return this.db.orm
      .select()
      .from(agentExecutionLogs)
      .where(eq(agentExecutionLogs.executionId, executionId))
      .orderBy(agentExecutionLogs.createdAt)
      .limit(limit)
      .all();
  }
}
