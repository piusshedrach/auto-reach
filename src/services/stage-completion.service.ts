import { readFile } from 'node:fs/promises';
import type { AgentExecutionRepository } from '../database/repositories/agent-execution.repository.js';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { PipelineRunRepository } from '../database/repositories/pipeline-run.repository.js';
import type { ResearchPackageRepository } from '../database/repositories/research-package.repository.js';
import {
  ARTIFACT_FILENAMES,
  RESEARCH_REVIEW_PATH,
  ResearchReviewRequest,
} from '../domain/artifacts.js';
import type { CompletionOutcome } from '../domain/execution.js';
import type { AgentExecutionResult, AgentRole } from '../providers/contracts.js';
import { selectTemplate } from '../modules/website/templates.js';
import { resolveInside } from '../utils/paths.js';
import {
  validateDesignArtifact,
  validateDevelopmentArtifact,
  validateResearchArtifact,
} from './artifacts/validator.js';
import type { PipelineService, PipelineStage } from './pipeline.service.js';
import type { WorkspaceService } from './workspace.service.js';

export interface StageCompletionDeps {
  executions: AgentExecutionRepository;
  businesses: BusinessRepository;
  pipelineRuns: PipelineRunRepository;
  pipeline: PipelineService;
  workspace: WorkspaceService;
  researchPackages: ResearchPackageRepository;
}

/**
 * The outcome of a completion callback. `awaiting_review` means the agent
 * produced something that parsed but is not safe to advance; the pipeline is
 * parked until a human approves or rejects it.
 */
export type StageOutcome = CompletionOutcome;

/**
 * Bridges an execution completion to the pipeline. This is the only place an
 * agent's artifact is allowed to advance a stage, and it validates the file on
 * disk before doing so.
 */
export class StageCompletionService {
  constructor(private readonly deps: StageCompletionDeps) {}

  async onCompleted(
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    result: AgentExecutionResult,
  ): Promise<StageOutcome> {
    const run = this.deps.pipelineRuns.findLatestForBusiness(execution.businessId);
    if (!run) {
      throw new Error(`No pipeline run for business '${execution.businessId}'`);
    }

    const root = this.deps.workspace.absolutePath(execution.businessId);
    const role = execution.agentType as AgentRole;

    if (role === 'research') {
      const artifact = result.artifacts?.[0] ?? ARTIFACT_FILENAMES.research;
      const validation = await validateResearchArtifact({
        workspaceRoot: root,
        businessId: execution.businessId,
        simulated: execution.simulated,
        relativePath: artifact,
      });

      const reviewRequest = await this.readReviewRequest(root);
      const missingInformation = [
        ...new Set([
          ...validation.criticalGaps,
          ...(reviewRequest?.missingInformation ?? []),
        ]),
      ];
      const needsReview = reviewRequest !== null || missingInformation.length > 0;

      await this.deps.researchPackages.save({
        businessId: execution.businessId,
        pipelineRunId: run.id,
        executionId: execution.id,
        status: needsReview ? 'partial' : 'complete',
        provider: execution.provider,
        artifactPath: artifact,
        notesPath: validation.notesPath,
        package: validation.package as unknown as Record<string, unknown>,
        missingInformation,
        simulated: execution.simulated,
      });

      if (needsReview) {
        const reason =
          reviewRequest?.reason ?? 'the research package is missing required information';
        await this.deps.pipeline.onResearchNeedsReview(run.id, {
          artifactPath: artifact,
          reason,
          missingInformation,
        });
        return { status: 'awaiting_review', reason, missingInformation };
      }

      await this.deps.pipeline.onResearchCompleted(run.id, artifact);
      return { status: 'advanced' };
    }

    if (role === 'design') {
      const artifact = result.artifacts?.[0] ?? ARTIFACT_FILENAMES.design;
      await validateDesignArtifact({
        workspaceRoot: root,
        businessId: execution.businessId,
        simulated: execution.simulated,
        relativePath: artifact,
      });
      await this.deps.pipeline.onDesignCompleted(run.id, artifact);
      return { status: 'advanced' };
    }

    if (role === 'development') {
      const artifact = result.artifacts?.[0] ?? ARTIFACT_FILENAMES.development;
      const business = this.deps.businesses.getByIdOrThrow(execution.businessId);
      const template = selectTemplate(business.category);

      await validateDevelopmentArtifact({
        workspaceRoot: root,
        businessId: execution.businessId,
        simulated: execution.simulated,
        relativePath: artifact,
        development: {
          businessName: business.name,
          phone: business.phone,
          allowedRemoteHosts: template.allowedRemoteHosts,
          forbiddenStrings: [
            template.originalIdentity.brandName,
            template.originalIdentity.wordmark,
            template.originalIdentity.phone,
          ],
        },
      });
      await this.deps.pipeline.onDevelopmentCompleted(run.id, artifact);
      return { status: 'advanced' };
    }

    throw new Error(`Unknown agent role '${role}'`);
  }

  /**
   * The agent asked for a human decision over the callback API while it was
   * still running. Park the pipeline without waiting for an artifact that may
   * never come.
   */
  async onReviewRequested(
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    review: { reason: string; missingInformation: string[] },
  ): Promise<void> {
    const run = this.deps.pipelineRuns.findLatestForBusiness(execution.businessId);
    if (!run) throw new Error(`No pipeline run for business '${execution.businessId}'`);
    if (execution.agentType !== 'research') {
      throw new Error(`Human review is not supported for the '${execution.agentType}' stage`);
    }

    await this.deps.pipeline.onResearchNeedsReview(run.id, {
      artifactPath: ARTIFACT_FILENAMES.research,
      reason: review.reason,
      missingInformation: review.missingInformation,
    });
  }

  async onFailed(
    execution: ReturnType<AgentExecutionRepository['getByIdOrThrow']>,
    error: { code: string; category?: string; message: string; retryable?: boolean },
  ): Promise<void> {
    const run = this.deps.pipelineRuns.findLatestForBusiness(execution.businessId);
    if (!run) return;

    const role = execution.agentType as AgentRole;
    if (role !== 'research' && role !== 'design' && role !== 'development') return;

    await this.deps.pipeline.onStageFailed(run.id, role as PipelineStage, error);
  }

  /**
   * A file-based review request is the fallback for an agent that cannot make
   * HTTP calls. An unreadable file still parks the stage: a lost request must
   * never be silently ignored.
   */
  private async readReviewRequest(
    root: string,
  ): Promise<{ reason: string; missingInformation: string[] } | null> {
    let text: string;
    try {
      text = await readFile(resolveInside(root, RESEARCH_REVIEW_PATH), 'utf8');
    } catch {
      return null;
    }

    try {
      const parsed = ResearchReviewRequest.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
    } catch {
      // fall through to the generic reason below
    }

    return {
      reason: 'the agent wrote a research review request that could not be parsed',
      missingInformation: [],
    };
  }
}
