import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { PipelineRunRepository } from '../database/repositories/pipeline-run.repository.js';
import {
  applyRunEvent,
  type BusinessStatus,
  type PipelineRunStatus,
} from '../domain/lifecycle.js';
import { idempotencyKey } from '../domain/task.js';
import { selectTemplate } from '../modules/website/templates.js';
import { ConflictError, IllegalStateError } from '../errors.js';
import { deterministicId } from '../utils/hash.js';
import type { WorkspaceService } from './workspace.service.js';
import type { BusinessLifecycleService } from './business-lifecycle.service.js';
import type { FollowUpService } from './followup.service.js';
import type { OutboxService } from './outbox.service.js';

export interface PipelineDeps {
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  pipelineRuns: PipelineRunRepository;
  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  events: EventRepository;
  workspace: WorkspaceService;
  followUps: FollowUpService;
  simulated: boolean;
  clock?: () => Date;
  previewFollowUpDelayMs?: number;
}

export interface StartPipelineResult {
  runId: string;
  taskId: string | null;
  status: 'started' | 'already_started';
}

export type PipelineStage = 'research' | 'design' | 'development' | 'deploy';

const STAGE_EVENT = {
  research: { failed: 'research.failed', retry: 'research.retry', status: 'research_failed' },
  design: { failed: 'design.failed', retry: 'design.retry', status: 'design_failed' },
  development: {
    failed: 'development.failed',
    retry: 'development.retry',
    status: 'development_failed',
  },
  deploy: { failed: 'deploy.failed', retry: 'deploy.retry', status: 'deployment_failed' },
} as const;

const STAGE_ACTIVE_STATUS = {
  research: 'researching',
  design: 'designing',
  development: 'developing',
  deploy: 'deploying',
} as const;

const TERMINAL_RUNS: readonly PipelineRunStatus[] = ['deployed', 'failed', 'cancelled'];

export class PipelineService {
  private readonly clock: () => Date;
  private readonly previewFollowUpDelayMs: number;

  constructor(private readonly deps: PipelineDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.previewFollowUpDelayMs = deps.previewFollowUpDelayMs ?? 60 * 60 * 1000;
  }

  async start(businessId: string): Promise<StartPipelineResult> {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    const status = business.status as BusinessStatus;
    const version = 1;

    if (status === 'in_pipeline') {
      const existing = this.deps.pipelineRuns.findLatestForBusiness(businessId);
      if (existing && !TERMINAL_RUNS.includes(existing.status as PipelineRunStatus)) {
        return { runId: existing.id, taskId: null, status: 'already_started' };
      }
    }

    if (status !== 'pipeline_pending') {
      throw new ConflictError(`Pipeline cannot start from '${status}'`, { businessId, status });
    }

    this.deps.lifecycle.apply(businessId, 'pipeline.started');

    const conversation = this.deps.conversations.findLatestForBusiness(businessId);
    const run = this.deps.pipelineRuns.create({
      businessId,
      generationVersion: version,
      simulated: this.deps.simulated,
      scenario: conversation?.scenario ?? 'happy',
      now: this.clock(),
    });

    const published = this.deps.outbox.publishTask({
      type: 'research_business',
      businessId,
      idempotencyKey: idempotencyKey.research(businessId, version),
      payload: this.researchPayload(businessId, version),
      maxAttempts: 1,
    });

    this.deps.pipelineRuns.update(run.id, {
      currentStage: 'research',
      status: 'queued',
    });

    this.deps.events.record(businessId, 'pipeline.started', {
      runId: run.id,
      taskId: published.taskId,
      generationVersion: version,
      simulated: this.deps.simulated,
    });

    await this.deps.outbox.flush();

    return { runId: run.id, taskId: published.taskId, status: 'started' };
  }

  /**
   * Called by a stage worker before it starts an agent. Moves a retried stage
   * back to its active state and applies `run.claimed` for the first research
   * attempt.
   */
  ensureStageReady(runId: string, stage: PipelineStage): PipelineRunStatus {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    const status = run.status as PipelineRunStatus;
    const active = STAGE_ACTIVE_STATUS[stage];

    if (status === active) return status;

    if (stage === 'research' && status === 'queued') {
      const transition = applyRunEvent('run.claimed', {
        status,
        stageAttempts: run.stageAttempts,
        maxStageAttempts: run.maxStageAttempts,
      });
      this.deps.pipelineRuns.update(runId, { status: transition.to, currentStage: 'research' });
      return transition.to;
    }

    if (status === STAGE_EVENT[stage].status) {
      const transition = applyRunEvent(STAGE_EVENT[stage].retry, {
        status,
        stageAttempts: run.stageAttempts,
        maxStageAttempts: run.maxStageAttempts,
      });
      this.deps.pipelineRuns.update(runId, { status: transition.to, currentStage: stage });
      return transition.to;
    }

    throw new IllegalStateError(
      `Pipeline run '${runId}' is '${status}' and cannot start the ${stage} stage`,
      { runId, stage, status },
    );
  }

  async onResearchCompleted(runId: string, artifactPath: string): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status !== 'researching') return;

    const transition = applyRunEvent('research.completed', {
      status: 'researching',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      researchArtifact: artifactPath,
      stageAttempts: 0,
      currentStage: 'design',
    });

    this.deps.outbox.publishTask({
      type: 'design_website',
      businessId: run.businessId,
      idempotencyKey: idempotencyKey.design(run.businessId, run.generationVersion),
      payload: {
        generationVersion: run.generationVersion,
        workspaceDir: this.deps.workspace.absolutePath(run.businessId),
        researchArtifact: artifactPath,
      },
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'pipeline.stage.completed', {
      runId,
      stage: 'research',
      artifact: artifactPath,
      simulated: run.simulated,
    });

    await this.deps.outbox.flush();
  }

  /**
   * Research parsed but is missing information (or the agent asked for a
   * decision). The run is parked in `research_review`; nothing is enqueued.
   * Idempotent: a duplicate completion leaves an already-parked run alone.
   */
  async onResearchNeedsReview(
    runId: string,
    input: {
      artifactPath: string;
      reason: string;
      missingInformation: string[];
    },
  ): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status === 'research_review') return;
    if (run.status !== 'researching') return;

    const transition = applyRunEvent('research.review_requested', {
      status: 'researching',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      researchArtifact: input.artifactPath,
      currentStage: 'research',
      lastError: {
        code: 'human_review_requested',
        message: input.reason,
        missingInformation: input.missingInformation,
        at: this.clock().toISOString(),
      },
    });

    this.deps.events.record(run.businessId, 'research.review_requested', {
      runId,
      reason: input.reason,
      missingInformation: input.missingInformation,
      artifact: input.artifactPath,
      simulated: run.simulated,
    });
  }

  /** A human accepts a partial research package; design is enqueued. */
  async approveResearch(runId: string, note?: string): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status !== 'research_review') {
      throw new ConflictError(`Research review completed for a run in '${run.status}'`, {
        runId,
        status: run.status,
      });
    }

    const transition = applyRunEvent('research.approved', {
      status: 'research_review',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    const artifactPath = run.researchArtifact ?? 'research/research-package.json';

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      researchArtifact: artifactPath,
      stageAttempts: 0,
      currentStage: 'design',
      lastError: null,
    });

    this.deps.outbox.publishTask({
      type: 'design_website',
      businessId: run.businessId,
      idempotencyKey: idempotencyKey.design(run.businessId, run.generationVersion),
      payload: {
        generationVersion: run.generationVersion,
        workspaceDir: this.deps.workspace.absolutePath(run.businessId),
        researchArtifact: artifactPath,
      },
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'research.review.approved', {
      runId,
      artifact: artifactPath,
      simulated: run.simulated,
    });
    this.recordReviewDecision(run.businessId, runId, 'approve', note, run.simulated);

    await this.deps.outbox.flush();
  }

  /** A human rejects a partial research package; the run fails and parks. */
  async rejectResearch(runId: string, reason: string): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status === 'failed') return;
    if (run.status !== 'research_review') {
      throw new ConflictError(`Research review completed for a run in '${run.status}'`, {
        runId,
        status: run.status,
      });
    }

    const transition = applyRunEvent('research.rejected', {
      status: 'research_review',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });
    const now = this.clock();

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      completedAt: now,
      lastError: { code: 'research_rejected', message: reason, at: now.toISOString() },
    });

    if (this.deps.businesses.getByIdOrThrow(run.businessId).status === 'in_pipeline') {
      this.deps.lifecycle.apply(run.businessId, 'pipeline.failed', {
        pipelineRun: { status: 'failed' },
      });
    }

    this.deps.events.record(run.businessId, 'research.review.rejected', {
      runId,
      reason,
      simulated: run.simulated,
    });
    this.recordReviewDecision(run.businessId, runId, 'reject', reason, run.simulated);

    await this.deps.outbox.flush();
  }

  /**
   * A human asks for another research attempt. The packed artifact is kept on
   * the run for audit, the run goes back to `researching`, and a fresh research
   * task is published. The task key is scoped to the review cycle so a duplicate
   * call cannot create a second attempt.
   */
  async retryResearch(runId: string, note: string): Promise<{ taskId: string }> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status !== 'research_review') {
      throw new ConflictError(`Research retry requested for a run in '${run.status}'`, {
        runId,
        status: run.status,
      });
    }

    const transition = applyRunEvent('research.retry', {
      status: 'research_review',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      currentStage: 'research',
      stageAttempts: 0,
      lastError: null,
    });

    const published = this.deps.outbox.publishTask({
      type: 'research_business',
      businessId: run.businessId,
      idempotencyKey: `${idempotencyKey.research(
        run.businessId,
        run.generationVersion,
      )}:review:${run.updatedAt.getTime()}`,
      payload: this.researchPayload(run.businessId, run.generationVersion),
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'research.review.retry', {
      runId,
      note,
      taskId: published.taskId,
      simulated: run.simulated,
    });
    this.recordReviewDecision(run.businessId, runId, 'retry', note, run.simulated);

    await this.deps.outbox.flush();
    return { taskId: published.taskId };
  }

  /** Durable, uniform record of what a human decided and why (plan §15.5). */
  private recordReviewDecision(
    businessId: string,
    runId: string,
    decision: 'approve' | 'reject' | 'retry',
    note: string | undefined,
    simulated: boolean,
  ): void {
    this.deps.events.record(businessId, 'review.decision', {
      runId,
      stage: 'research',
      decision,
      note: note ?? null,
      actor: 'operator',
      simulated,
      at: this.clock().toISOString(),
    });
  }

  async onDesignCompleted(runId: string, artifactPath: string): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status !== 'designing') return;

    const transition = applyRunEvent('design.completed', {
      status: 'designing',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      designArtifact: artifactPath,
      stageAttempts: 0,
      currentStage: 'development',
    });

    const template = selectTemplate(
      this.deps.businesses.getByIdOrThrow(run.businessId).category,
    );

    this.deps.outbox.publishTask({
      type: 'develop_website',
      businessId: run.businessId,
      idempotencyKey: idempotencyKey.development(run.businessId, run.generationVersion),
      payload: {
        generationVersion: run.generationVersion,
        workspaceDir: this.deps.workspace.absolutePath(run.businessId),
        templateId: template.id,
        designArtifact: artifactPath,
        repairAttempt: 0,
      },
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'pipeline.stage.completed', {
      runId,
      stage: 'design',
      artifact: artifactPath,
      simulated: run.simulated,
    });

    await this.deps.outbox.flush();
  }

  async onDevelopmentCompleted(runId: string, artifactPath: string): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status !== 'developing') return;

    const transition = applyRunEvent('development.completed', {
      status: 'developing',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      websiteDir: `${this.deps.workspace.absolutePath(run.businessId)}/website`,
      stageAttempts: 0,
      currentStage: 'deploy',
    });

    this.deps.outbox.publishTask({
      type: 'deploy_site',
      businessId: run.businessId,
      idempotencyKey: idempotencyKey.deployment(run.businessId, run.generationVersion),
      payload: {
        generationVersion: run.generationVersion,
        workspaceDir: this.deps.workspace.absolutePath(run.businessId),
        projectName: projectName(run.businessId, run.generationVersion),
      },
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'pipeline.stage.completed', {
      runId,
      stage: 'development',
      artifact: artifactPath,
      simulated: run.simulated,
    });

    await this.deps.outbox.flush();
  }

  async onDeployed(
    runId: string,
    deployment: {
      url: string;
      externalDeploymentId: string | null;
      /** The deployment row the follow-up messages must read the URL from. */
      deploymentId: string;
    },
  ): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (run.status === 'deployed') return;
    if (run.status !== 'deploying') {
      throw new IllegalStateError(
        `Deployment completed for a run in '${run.status}'`,
        { runId, status: run.status },
      );
    }

    const transition = applyRunEvent('deploy.completed', {
      status: 'deploying',
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    const now = this.clock();
    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      previewUrl: deployment.url,
      currentStage: 'deployed',
      completedAt: now,
    });

    const business = this.deps.businesses.getByIdOrThrow(run.businessId);
    if (business.status === 'in_pipeline') {
      this.deps.lifecycle.apply(run.businessId, 'pipeline.deployed', {
        pipelineRun: { status: 'deployed' },
      });
    }

    const conversation = this.deps.conversations.findLatestForBusiness(run.businessId);
    if (conversation) {
      this.deps.outbox.publishTask({
        type: 'send_preview',
        businessId: run.businessId,
        idempotencyKey: idempotencyKey.preview(run.businessId, run.generationVersion),
        payload: {
          conversationId: conversation.id,
          deploymentId: deployment.deploymentId,
        },
        maxAttempts: 3,
      });

      await this.deps.followUps.schedule(run.businessId, {
        reason: 'preview_nudge',
        generationVersion: run.generationVersion,
        delayMs: this.previewFollowUpDelayMs,
        conversationId: conversation.id,
        deploymentId: deployment.deploymentId,
      });
    }

    this.deps.events.record(run.businessId, 'pipeline.deployed', {
      runId,
      deploymentId: deployment.deploymentId,
      url: deployment.url,
      externalDeploymentId: deployment.externalDeploymentId,
      simulated: run.simulated,
    });

    await this.deps.outbox.flush();
  }

  /**
   * A stage failed. Retry while the stage has attempts left; otherwise fail the
   * run and park the business for a human. Late failures for a stage the run has
   * already left are ignored.
   */
  async onStageFailed(
    runId: string,
    stage: PipelineStage,
    error: { code: string; category?: string; message: string; retryable?: boolean },
  ): Promise<void> {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    const status = run.status as PipelineRunStatus;

    if (TERMINAL_RUNS.includes(status)) return;
    if (status !== STAGE_ACTIVE_STATUS[stage]) return;

    const attempts = run.stageAttempts + 1;
    const now = this.clock();
    const retryable = error.retryable !== false;

    const transition = applyRunEvent(STAGE_EVENT[stage].failed, {
      status,
      stageAttempts: retryable ? attempts : run.maxStageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    if (transition.to === 'failed') {
      this.deps.pipelineRuns.update(runId, {
        status: 'failed',
        stageAttempts: attempts,
        lastError: { ...error, at: now.toISOString() },
        completedAt: now,
      });

      this.deps.lifecycle.apply(run.businessId, 'pipeline.failed', {
        pipelineRun: { status: 'failed' },
      });

      this.deps.events.record(run.businessId, 'pipeline.failed', {
        runId,
        stage,
        attempts,
        error,
        simulated: run.simulated,
      });

      await this.deps.outbox.flush();
      return;
    }

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      stageAttempts: attempts,
      lastError: { ...error, at: now.toISOString() },
    });

    this.deps.outbox.publishTask({
      type: this.retryTaskType(stage),
      businessId: run.businessId,
      idempotencyKey: `${this.stageKey(stage, run.businessId, run.generationVersion)}:retry:${attempts}`,
      payload: this.retryPayload(run.businessId, run.generationVersion, stage, run.researchArtifact, run.designArtifact, attempts),
      delayMs: 0,
      maxAttempts: 1,
    });

    this.deps.events.record(run.businessId, 'pipeline.stage.retry', {
      runId,
      stage,
      attempts,
      maxStageAttempts: run.maxStageAttempts,
      error,
      simulated: run.simulated,
    });

    await this.deps.outbox.flush();
  }

  cancel(runId: string, reason: string): void {
    const run = this.deps.pipelineRuns.getByIdOrThrow(runId);
    if (TERMINAL_RUNS.includes(run.status as PipelineRunStatus)) return;

    const transition = applyRunEvent('run.cancelled', {
      status: run.status as PipelineRunStatus,
      stageAttempts: run.stageAttempts,
      maxStageAttempts: run.maxStageAttempts,
    });

    this.deps.pipelineRuns.update(runId, {
      status: transition.to,
      completedAt: this.clock(),
      lastError: { code: 'cancelled', message: reason },
    });

    this.deps.events.record(run.businessId, 'pipeline.cancelled', {
      runId,
      reason,
      simulated: run.simulated,
    });
  }

  private researchPayload(businessId: string, version: number): Record<string, unknown> {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    return {
      generationVersion: version,
      workspaceDir: this.deps.workspace.absolutePath(businessId),
      knownFacts: {
        name: business.name,
        category: business.category,
        city: business.location,
        website: business.website,
      },
    };
  }

  private stageKey(stage: PipelineStage, businessId: string, version: number): string {
    switch (stage) {
      case 'research':
        return idempotencyKey.research(businessId, version);
      case 'design':
        return idempotencyKey.design(businessId, version);
      case 'development':
        return idempotencyKey.development(businessId, version);
      case 'deploy':
        return idempotencyKey.deployment(businessId, version);
    }
  }

  private retryTaskType(stage: PipelineStage) {
    switch (stage) {
      case 'research':
        return 'research_business' as const;
      case 'design':
        return 'design_website' as const;
      case 'development':
        return 'develop_website' as const;
      case 'deploy':
        return 'deploy_site' as const;
    }
  }

  private retryPayload(
    businessId: string,
    version: number,
    stage: PipelineStage,
    researchArtifact: string | null,
    designArtifact: string | null,
    attempts: number,
  ): Record<string, unknown> {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    const workspaceDir = this.deps.workspace.absolutePath(businessId);

    switch (stage) {
      case 'research':
        return {
          generationVersion: version,
          workspaceDir,
          knownFacts: {
            name: business.name,
            category: business.category,
            city: business.location,
            website: business.website,
          },
        };
      case 'design':
        return {
          generationVersion: version,
          workspaceDir,
          researchArtifact: researchArtifact ?? 'research/research-package.json',
        };
      case 'development':
        return {
          generationVersion: version,
          workspaceDir,
          templateId: selectTemplate(business.category).id,
          designArtifact: designArtifact ?? 'design/design-package.json',
          repairAttempt: Math.min(attempts, 3),
        };
      case 'deploy':
        return {
          generationVersion: version,
          workspaceDir,
          projectName: projectName(businessId, version),
        };
    }
  }
}

/** Stable project name for deployment. Never derived from the business name. */
export function projectName(businessId: string, version: number): string {
  return `site-${deterministicId('p', `${businessId}:${version}`, 12).slice(2)}`;
}
