import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { DeploymentRepository } from '../database/repositories/deployment.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { PipelineRunRepository } from '../database/repositories/pipeline-run.repository.js';
import { IllegalStateError } from '../errors.js';
import { selectTemplate } from '../modules/website/templates.js';
import type { DeploymentProvider } from '../providers/contracts.js';
import { validateDevelopmentArtifact } from './artifacts/validator.js';
import type { PipelineService } from './pipeline.service.js';
import type { WorkspaceService } from './workspace.service.js';

export interface DeploymentDeps {
  businesses: BusinessRepository;
  deployments: DeploymentRepository;
  pipelineRuns: PipelineRunRepository;
  events: EventRepository;
  pipeline: PipelineService;
  workspace: WorkspaceService;
  provider: DeploymentProvider;
  simulated: boolean;
  clock?: () => Date;
}

export interface DeployInput {
  taskId: string;
  businessId: string;
  generationVersion: number;
  workspaceDir: string;
  projectName: string;
  scenario?: string | null;
}

export interface DeployOutcome {
  status: 'deployed' | 'failed';
  deploymentId: string;
  url: string | null;
  simulated: boolean;
  reason?: string;
}

/**
 * Deployment stage. The build report is validated again here, so a deployment
 * cannot proceed on the strength of an agent's own `ok: true`.
 */
export class DeploymentService {
  private readonly clock: () => Date;

  constructor(private readonly deps: DeploymentDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  async deploy(input: DeployInput): Promise<DeployOutcome> {
    const run = this.deps.pipelineRuns.findLatestForBusiness(input.businessId);
    if (!run) {
      throw new IllegalStateError(`No pipeline run for business '${input.businessId}'`);
    }
    if (run.status !== 'deploying') {
      throw new IllegalStateError(
        `Deployment cannot run while the pipeline is '${run.status}'`,
        { runId: run.id, status: run.status },
      );
    }

    const business = this.deps.businesses.getByIdOrThrow(input.businessId);
    const template = selectTemplate(business.category);

    await validateDevelopmentArtifact({
      workspaceRoot: this.deps.workspace.absolutePath(input.businessId),
      businessId: input.businessId,
      simulated: this.deps.simulated,
      relativePath: 'website/build-report.json',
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

    const now = this.clock();
    const record = this.deps.deployments.create({
      businessId: input.businessId,
      taskId: input.taskId,
      provider: this.deps.provider.meta.name,
      status: 'deploying',
      generationVersion: input.generationVersion,
      simulated: this.deps.simulated,
      scenario: input.scenario ?? run.scenario,
      now,
    });

    const result = await this.deps.provider.deploy({
      businessId: input.businessId,
      taskId: input.taskId,
      workspaceDir: input.workspaceDir,
      projectName: input.projectName,
      generationVersion: input.generationVersion,
      scenario: input.scenario ?? run.scenario ?? undefined,
    });

    if (result.status === 'deployed' && result.url) {
      this.deps.deployments.update(record.id, {
        status: 'deployed',
        externalDeploymentId: result.externalDeploymentId,
        url: result.url,
        completedAt: this.clock(),
      });

      this.deps.events.record(input.businessId, 'deployment.completed', {
        deploymentId: record.id,
        taskId: input.taskId,
        provider: result.provider,
        externalDeploymentId: result.externalDeploymentId,
        url: result.url,
        simulated: result.simulated,
      });

      await this.deps.pipeline.onDeployed(run.id, {
        url: result.url,
        externalDeploymentId: result.externalDeploymentId,
        deploymentId: record.id,
      });

      return {
        status: 'deployed',
        deploymentId: record.id,
        url: result.url,
        simulated: result.simulated,
      };
    }

    const error = result.error ?? {
      code: 'deployment_failed',
      message: 'Deployment provider did not return a URL',
    };

    this.deps.deployments.update(record.id, {
      status: 'failed',
      error,
      completedAt: this.clock(),
    });

    this.deps.events.record(input.businessId, 'deployment.failed', {
      deploymentId: record.id,
      taskId: input.taskId,
      provider: result.provider,
      error,
      simulated: result.simulated,
    });

    await this.deps.pipeline.onStageFailed(run.id, 'deploy', {
      code: error.code,
      message: error.message,
      retryable: true,
    });

    return {
      status: 'failed',
      deploymentId: record.id,
      url: null,
      simulated: result.simulated,
      reason: error.code,
    };
  }
}
