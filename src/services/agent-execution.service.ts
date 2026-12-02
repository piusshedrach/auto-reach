import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { AgentExecutionRepository } from '../database/repositories/agent-execution.repository.js';
import type { TaskRepository } from '../database/repositories/task.repository.js';
import {
  EXECUTION_ERROR_STATUS,
  isTerminalExecutionStatus,
  type AgentExecutionStatus,
  type CompletionOutcome,
} from '../domain/execution.js';
import { assessFailure } from '../domain/failure.js';
import { AppError, ConflictError, NotFoundError } from '../errors.js';
import type {
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentProgressEvent,
  AgentRole,
} from '../providers/contracts.js';
import { safeEqual, sha256Hex } from '../utils/hash.js';

export interface AgentExecutionDeps {
  executions: AgentExecutionRepository;
  tasks: TaskRepository;
  simulated: boolean;
  callbackBaseUrl: string;
  clock?: () => Date;
  /** Validates the artifact and advances the pipeline. Must be idempotent. */
  onCompleted: (
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    result: AgentExecutionResult,
  ) => Promise<CompletionOutcome>;
  /** Records the stage failure. Must be idempotent. */
  onFailed: (
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    error: { code: string; category?: string; message: string; retryable?: boolean },
  ) => Promise<void>;
  /** Parks the stage after an agent asks for a human decision. */
  onReviewRequested: (
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    review: { reason: string; missingInformation: string[] },
  ) => Promise<void>;
}

export interface StartExecutionInput {
  taskId: string;
  businessId: string;
  agentRole: AgentRole;
  provider?: string;
  instructions: string;
  workspaceDir: string;
  context: Record<string, unknown>;
  timeoutMs?: number;
  scenario?: string | null;
}

export interface StartExecutionResult {
  executionId: string;
  callbackToken: string;
  request: AgentExecutionRequest;
}

export interface CompleteResult {
  status: 'completed' | 'failed' | 'already_terminal';
  executionStatus: AgentExecutionStatus;
}

const ROLE_SUBDIRECTORY: Record<AgentRole, string> = {
  research: 'research',
  design: 'design',
  development: 'website',
};

/**
 * The execution manager.
 *
 * A runner starts work and reports progress. It cannot mark a stage successful:
 * `complete()` runs the artifact validator first, and only then lets the
 * pipeline advance. Duplicate callbacks re-run the idempotent completion handler
 * instead of advancing twice.
 */
export class AgentExecutionService {
  private readonly clock: () => Date;

  constructor(private readonly deps: AgentExecutionDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  async start(input: StartExecutionInput): Promise<StartExecutionResult> {
    const now = this.clock();
    const token = randomBytes(32).toString('hex');
    const timeoutMs = input.timeoutMs ?? 10 * 60 * 1000;

    const execution = this.deps.executions.create({
      taskId: input.taskId,
      businessId: input.businessId,
      agentType: input.agentRole,
      provider: input.provider ?? 'simulated-agent',
      providerConfig: {
        agentRole: input.agentRole,
        callbackTokenHash: sha256Hex(token),
        scenario: input.scenario ?? null,
        instructions: input.instructions,
        // Who created this execution, so a restart can tell a live supervisor
        // from a machine that rebooted (plan §15.3).
        supervisor: currentProcessIdentity(),
      },
      workspacePath: input.workspaceDir,
      simulated: this.deps.simulated,
      scenario: input.scenario ?? null,
      timeoutAt: new Date(now.getTime() + timeoutMs),
      now,
    });

    this.deps.executions.update(execution.id, {
      status: 'running',
      startedAt: now,
      lastHeartbeatAt: now,
    });

    this.deps.executions.appendLog(execution.id, 'info', 'execution started', {
      agentRole: input.agentRole,
      simulated: this.deps.simulated,
      taskId: input.taskId,
    });

    const request: AgentExecutionRequest = {
      executionId: execution.id,
      taskId: input.taskId,
      businessId: input.businessId,
      agentRole: input.agentRole,
      instructions: input.instructions,
      workspace: {
        root: input.workspaceDir,
        workingDirectory: join(input.workspaceDir, ROLE_SUBDIRECTORY[input.agentRole]),
      },
      context: input.context,
      callback: {
        baseUrl: this.deps.callbackBaseUrl,
        token,
      },
      timeoutMs,
      scenario: input.scenario ?? undefined,
    };

    return { executionId: execution.id, callbackToken: token, request };
  }

  recordProgress(executionId: string, token: string, event: AgentProgressEvent): void {
    const execution = this.requireExecution(executionId);
    this.assertToken(execution, token);
    if (execution.status !== 'running' && execution.status !== 'queued') return;

    this.deps.executions.appendLog(execution.id, 'info', event.message, {
      ...event.payload,
      simulated: execution.simulated,
    });
    this.deps.executions.update(execution.id, { lastHeartbeatAt: this.clock() });
  }

  async complete(
    executionId: string,
    token: string,
    result: AgentExecutionResult,
  ): Promise<CompleteResult> {
    const execution = this.requireExecution(executionId);
    this.assertToken(execution, token);

    if (result.executionId !== executionId) {
      throw new ConflictError('Completion result belongs to a different execution', {
        expected: executionId,
        received: result.executionId,
      });
    }

    if (this.isTerminal(execution.status)) {
      if (execution.status === 'completed') {
        // Duplicate callback: re-run the idempotent handler so a crash between
        // advancement and persistence still converges.
        await this.deps.onCompleted(execution, result);
      }
      return { status: 'already_terminal', executionStatus: execution.status };
    }

    if (result.status === 'failed') {
      const code = result.error?.code ?? 'agent_failed';
      const terminal = EXECUTION_ERROR_STATUS[code] ?? 'failed';
      const now = this.clock();
      const assessment = assessFailure(code);

      this.deps.executions.update(execution.id, {
        status: terminal,
        completedAt: now,
        error: {
          ...(result.error ?? { code: 'agent_failed', message: 'Agent reported failure' }),
          category: assessment.category,
        },
        result: result as unknown as Record<string, unknown>,
      });
      this.deps.executions.appendLog(execution.id, 'error', 'execution failed', {
        code,
        category: assessment.category,
        message: result.error?.message,
        simulated: execution.simulated,
      });

      await this.deps.onFailed(execution, {
        code,
        category: assessment.category,
        message: result.error?.message ?? 'Agent reported failure',
        // An external side effect must be reconciled before any retry, and a
        // failure the plan routes to a human never retries on its own.
        retryable:
          code !== 'cancelled' &&
          assessment.retryable &&
          !assessment.requiresReview &&
          !assessment.externalSideEffect,
      });

      return { status: 'failed', executionStatus: terminal };
    }

    try {
      // Validate the artifact and advance the pipeline before recording success.
      const outcome = await this.deps.onCompleted(execution, result);

      if (outcome.status === 'awaiting_review') {
        this.deps.executions.update(execution.id, {
          status: 'awaiting_review',
          completedAt: this.clock(),
          result: result as unknown as Record<string, unknown>,
          error: {
            code: 'human_review_requested',
            message: outcome.reason,
            missingInformation: outcome.missingInformation,
          },
        });
        this.deps.executions.appendLog(
          execution.id,
          'warn',
          'execution finished; awaiting human review',
          {
            reason: outcome.reason,
            missingInformation: outcome.missingInformation,
            simulated: execution.simulated,
          },
        );

        return { status: 'completed', executionStatus: 'awaiting_review' };
      }
    } catch (err) {
      const now = this.clock();
      const message = err instanceof Error ? err.message : String(err);

      this.deps.executions.update(execution.id, {
        status: 'failed',
        completedAt: now,
        error: { code: 'invalid_artifact', message },
        result: result as unknown as Record<string, unknown>,
      });
      this.deps.executions.appendLog(execution.id, 'error', 'artifact validation failed', {
        message,
        simulated: execution.simulated,
      });

      await this.deps.onFailed(execution, {
        code: 'invalid_artifact',
        message,
        retryable: true,
      });

      throw err;
    }

    this.deps.executions.update(execution.id, {
      status: 'completed',
      completedAt: this.clock(),
      result: result as unknown as Record<string, unknown>,
    });
    this.deps.executions.appendLog(execution.id, 'info', 'execution completed', {
      simulated: execution.simulated,
      artifacts: result.artifacts ?? [],
    });

    return { status: 'completed', executionStatus: 'completed' };
  }

  /**
   * The agent asks for a human decision. This is a terminal state for the
   * execution: no automatic retry, no advancement. A human approves or rejects
   * the stage through the pipeline review endpoint.
   */
  async requestReview(
    executionId: string,
    token: string,
    review: { reason: string; missingInformation: string[] },
  ): Promise<boolean> {
    const execution = this.requireExecution(executionId);
    this.assertToken(execution, token);

    if (execution.status === 'awaiting_review') return false;
    if (this.isTerminal(execution.status)) return false;

    if (execution.agentType !== 'research') {
      throw new ConflictError(
        `Human review is not supported for the '${execution.agentType}' stage`,
        { executionId, agentType: execution.agentType },
      );
    }

    this.deps.executions.update(execution.id, {
      status: 'awaiting_review',
      completedAt: this.clock(),
      error: {
        code: 'human_review_requested',
        message: review.reason,
        missingInformation: review.missingInformation,
      },
    });
    this.deps.executions.appendLog(execution.id, 'warn', 'agent requested human review', {
      reason: review.reason,
      missingInformation: review.missingInformation,
      simulated: execution.simulated,
    });

    await this.deps.onReviewRequested(execution, review);
    return true;
  }

  async timeout(executionId: string, reason: 'timeout' | 'completion_missing'): Promise<boolean> {
    const execution = this.requireExecution(executionId);
    if (this.isTerminal(execution.status)) return false;

    const now = this.clock();
    this.deps.executions.update(execution.id, {
      status: 'timed_out',
      completedAt: now,
      error: {
        code: reason,
        message:
          reason === 'timeout'
            ? 'Agent exceeded its timeout'
            : 'Agent exited without a completion callback',
      },
    });
    this.deps.executions.appendLog(execution.id, 'error', 'execution timed out', {
      reason,
      simulated: execution.simulated,
    });

    await this.deps.onFailed(execution, {
      code: reason,
      message:
        reason === 'timeout'
          ? 'Agent exceeded its timeout'
          : 'Agent exited without a completion callback',
      retryable: true,
    });

    return true;
  }

  async cancel(executionId: string, reason: string): Promise<boolean> {
    const execution = this.requireExecution(executionId);
    if (this.isTerminal(execution.status)) return false;

    this.deps.executions.update(execution.id, {
      status: 'cancelled',
      completedAt: this.clock(),
      error: { code: 'cancelled', message: reason },
    });
    this.deps.executions.appendLog(execution.id, 'warn', 'execution cancelled', {
      reason,
      simulated: execution.simulated,
    });

    await this.deps.onFailed(execution, {
      code: 'cancelled',
      message: reason,
      retryable: false,
    });

    return true;
  }

  /** Recover executions whose process died without calling back. */
  async reapStale(now = this.clock()): Promise<number> {
    const stale = this.deps.executions.listTimedOutCandidates(now);
    let reaped = 0;
    for (const execution of stale) {
      if (await this.timeout(execution.id, 'completion_missing')) reaped += 1;
    }
    return reaped;
  }

  /**
   * Startup reconciliation (plan §15.3).
   *
   * Every unfinished execution is examined once, before new work is claimed:
   * an expired timeout is reaped as `timeout`; a supervisor that is provably
   * gone is reaped as `completion_missing`; an execution whose supervisor may
   * still be alive is left alone. The check never starts a replacement
   * execution, so a live but slow agent is not duplicated.
   */
  async reconcileOnStartup(now = this.clock()): Promise<ReconcileSummary> {
    const active = this.deps.executions.listByStatus(['queued', 'running'], 500);
    const self = currentProcessIdentity();
    const summary: ReconcileSummary = {
      inspected: active.length,
      timedOut: 0,
      lostSupervisor: 0,
      leftRunning: 0,
    };

    for (const execution of active) {
      if (execution.timeoutAt && execution.timeoutAt.getTime() <= now.getTime()) {
        if (await this.timeout(execution.id, 'timeout')) summary.timedOut += 1;
        continue;
      }

      const configured = (execution.providerConfig as Record<string, unknown> | null)?.supervisor;
      if (supervisorLiveness(configured, self) === 'dead') {
        if (await this.timeout(execution.id, 'completion_missing')) summary.lostSupervisor += 1;
        continue;
      }

      summary.leftRunning += 1;
    }

    return summary;
  }

  detail(executionId: string) {
    const execution = this.requireExecution(executionId);
    const task = execution.taskId ? this.deps.tasks.findById(execution.taskId) : null;
    return {
      execution,
      logs: this.deps.executions.listLogs(executionId),
      task,
    };
  }

  private requireExecution(executionId: string) {
    const execution = this.deps.executions.findById(executionId);
    if (!execution) throw new NotFoundError('Agent execution', executionId);
    return execution;
  }

  private assertToken(
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    token: string,
  ): void {
    const hash = (execution.providerConfig as Record<string, unknown> | null)?.callbackTokenHash;
    if (typeof hash !== 'string' || !safeEqual(hash, sha256Hex(token))) {
      // A wrong callback token is an authentication failure, not a state
      // conflict. The execution id is safe to echo; the token never is.
      throw new AppError(401, 'unauthorized', 'Invalid agent callback token', {
        executionId: execution.id,
      });
    }
  }

  private isTerminal(status: string): status is AgentExecutionStatus {
    return isTerminalExecutionStatus(status as AgentExecutionStatus);
  }
}

export interface ReconcileSummary {
  inspected: number;
  timedOut: number;
  lostSupervisor: number;
  leftRunning: number;
}

export interface ProcessIdentity {
  host: string;
  pid: number;
  /** Wall-clock start of the supervisor process, for PID-reuse detection. */
  startedAt: string;
}

/**
 * Computed once, not per call: `Date.now() - uptime` drifts by milliseconds
 * between calls, and an identity that changes cannot be compared across the
 * start and reconcile paths.
 */
const PROCESS_STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();
const PROCESS_HOST = hostname();

export function currentProcessIdentity(): ProcessIdentity {
  return {
    host: PROCESS_HOST,
    pid: process.pid,
    startedAt: PROCESS_STARTED_AT,
  };
}

/**
 * Is the process that started this execution still around?
 *
 * `unknown` is deliberate: a different host, a PID we may not signal, or
 * missing metadata all mean we cannot prove the supervisor is gone. In those
 * cases the timeout remains the authority, so nothing is reaped early.
 */
export function supervisorLiveness(
  raw: unknown,
  self: ProcessIdentity,
): 'alive' | 'dead' | 'unknown' {
  if (!raw || typeof raw !== 'object') return 'unknown';
  const meta = raw as { host?: unknown; pid?: unknown; startedAt?: unknown };
  if (typeof meta.pid !== 'number' || !Number.isInteger(meta.pid) || meta.pid <= 0) {
    return 'unknown';
  }
  if (meta.host !== self.host) return 'unknown';

  if (meta.pid === self.pid) {
    // Same PID after a restart means reuse: the stored start time must match.
    return meta.startedAt === self.startedAt ? 'alive' : 'dead';
  }

  try {
    process.kill(meta.pid, 0);
    return 'alive';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'dead' : 'unknown';
  }
}
