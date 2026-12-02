import type { QueueName } from '../src/config/queues.js';
import { renderTemplate } from '../src/config/outreach.js';
import type { AgentRole } from '../src/providers/contracts.js';
import type { ServiceContext } from '../src/services/context.js';
import type { DispatchResult } from '../src/services/message-dispatch.service.js';
import type { PipelineStage } from '../src/services/pipeline.service.js';
import { renderResearchInstructions } from '../src/modules/research/prompts/research.prompt.js';
import { renderDesignInstructions } from '../src/modules/website/prompts/design.prompt.js';
import { renderDevelopmentInstructions } from '../src/modules/website/prompts/development.prompt.js';
import {
  requireTemplate,
  selectTemplate,
  type WebsiteTemplate,
} from '../src/modules/website/templates.js';
import { templateDirectory } from '../src/modules/website/customizer.js';
import type { ClaimedJob } from '../src/queues/contracts.js';
import type { Processor } from './_shared.js';

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Job payload is missing '${field}'`);
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Resolve the URL a preview message must carry from the deployment row.
 *
 * The job carries only a deployment id. The URL is read here so a message can
 * never announce a URL the deployment table does not hold, and a missing or
 * failed deployment produces a recorded skip instead of a send (plan §14.1).
 */
function resolvePreviewDeployment(
  ctx: ServiceContext,
  businessId: string,
  payload: Record<string, unknown>,
  followUp: 'preview' | 'preview_nudge',
): { url: string } | { skipped: string } {
  const deploymentId = asString(payload.deploymentId, 'deploymentId');
  const deployment = ctx.deployments.findById(deploymentId);

  if (!deployment || deployment.businessId !== businessId) {
    ctx.events.record(businessId, 'preview.skipped', {
      reason: 'deployment_not_found',
      deploymentId,
      followUp,
    });
    return { skipped: 'deployment_not_found' };
  }

  if (deployment.status !== 'deployed' || !deployment.url) {
    ctx.events.record(businessId, 'preview.skipped', {
      reason: 'deployment_not_ready',
      deploymentId,
      deploymentStatus: deployment.status,
      followUp,
    });
    return { skipped: 'deployment_not_ready' };
  }

  return { url: deployment.url };
}

/** A send that was deliberately not attempted, in the dispatch result shape. */
function blockedDispatch(
  ctx: ServiceContext,
  businessId: string,
  reason: string,
): DispatchResult {
  return {
    status: 'blocked',
    messageId: null,
    providerMessageId: null,
    businessStatus: ctx.businesses.getByIdOrThrow(businessId).status as DispatchResult['businessStatus'],
    simulated: ctx.simulated,
    reason,
  };
}

function templateForDevelopment(payload: Record<string, unknown>, businessCategory: string | null): WebsiteTemplate {
  const requested = typeof payload.templateId === 'string' ? payload.templateId : null;
  if (requested) {
    try {
      return requireTemplate(requested);
    } catch {
      // A stale template id falls back to the registry's category selection.
    }
  }
  return selectTemplate(businessCategory);
}

/**
 * Agent stages share one path: ensure the run is in the right state, start an
 * execution, let the runner write artifacts, then submit the result through the
 * execution manager. The manager validates before the pipeline advances.
 */
async function runAgentStage(
  ctx: ServiceContext,
  job: ClaimedJob,
  role: AgentRole,
): Promise<unknown> {
  const run = ctx.pipelineRuns.findLatestForBusiness(job.businessId);
  if (!run) throw new Error(`No pipeline run for business '${job.businessId}'`);

  ctx.pipeline.ensureStageReady(run.id, role as PipelineStage);

  const business = ctx.businesses.getByIdOrThrow(job.businessId);
  const payload = job.payload;
  const workspaceDir =
    typeof payload.workspaceDir === 'string'
      ? payload.workspaceDir
      : ctx.workspace.absolutePath(job.businessId);

  const knownFacts = asRecord(payload.knownFacts);
  const scenario = run.scenario ?? 'happy';

  const context: Record<string, unknown> = {
    knownFacts: {
      name: business.name,
      category: business.category,
      city: business.location,
      website: business.website,
      ...knownFacts,
    },
    phone: business.phone,
    email: business.email,
    location: business.location,
    generationVersion: run.generationVersion,
    simulated: ctx.simulated,
  };

  const template =
    role === 'development'
      ? templateForDevelopment(payload, business.category)
      : selectTemplate(business.category);

  if (role === 'design') {
    context.researchArtifact = asString(payload.researchArtifact, 'researchArtifact');
  }
  if (role === 'development') {
    context.designArtifact = asString(payload.designArtifact, 'designArtifact');
    context.repairAttempt = payload.repairAttempt ?? 0;
  }
  context.templateId = template.id;
  context.templateDirectory = templateDirectory(template);

  const started = await ctx.execution.start({
    taskId: job.id,
    businessId: job.businessId,
    agentRole: role,
    provider: ctx.providers.agentRunner.meta.name,
    instructions:
      role === 'research'
        ? renderResearchInstructions({
            businessId: job.businessId,
            workspaceDir,
            knownFacts: {
              name: business.name,
              category: business.category,
              city: business.location,
              website: business.website,
              phone: business.phone,
              email: business.email,
              location: business.location,
            },
          })
        : role === 'design'
          ? renderDesignInstructions({
              businessId: job.businessId,
              workspaceDir,
              businessName: business.name,
              category: business.category,
              city: business.location,
              researchArtifact: asString(payload.researchArtifact, 'researchArtifact'),
              templateId: template.id,
              templateName: template.name,
            })
          : renderDevelopmentInstructions({
              businessId: job.businessId,
              workspaceDir,
              businessName: business.name,
              phone: business.phone,
              email: business.email,
              address: null,
              templateId: template.id,
              templateName: template.name,
              templateDirectory: templateDirectory(template),
              entryPoint: template.entryPoint,
              designArtifact: asString(payload.designArtifact, 'designArtifact'),
              repairAttempt: Number(payload.repairAttempt ?? 0),
            }),
    workspaceDir,
    context,
    timeoutMs: 5 * 60 * 1000,
    scenario,
  });

  let result;
  try {
    result = await ctx.providers.agentRunner.execute(started.request, {
      onProgress: (event) =>
        ctx.execution.recordProgress(started.executionId, started.callbackToken, event),
    });
  } catch (err) {
    // The runner died without a completion callback. Leave the execution
    // running so the stale-execution sweeper records `completion_missing`;
    // rethrow so the queue retries the task.
    throw err;
  }

  if (scenario === 'agent_no_callback') {
    return { status: 'awaiting_callback', executionId: started.executionId };
  }

  const completion = await ctx.execution.complete(
    started.executionId,
    started.callbackToken,
    result,
  );

  return {
    executionId: started.executionId,
    ...completion,
  };
}

export function createProcessor(queue: QueueName, ctx: ServiceContext): Processor {
  switch (queue) {
    case 'outreach':
      return (job) => processOutreach(ctx, job);
    case 'followup':
      return (job) => processFollowUp(ctx, job);
    case 'classification':
      return (job) => processClassification(ctx, job);
    case 'research':
      return (job) => processResearch(ctx, job);
    case 'development':
      return (job) => processDevelopment(ctx, job);
    case 'deployment':
      return (job) => processDeployment(ctx, job);
  }
}

async function processOutreach(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  switch (job.name) {
    case 'send_outreach': {
      const conversationId = asString(job.payload.conversationId, 'conversationId');
      const body = asString(job.payload.messageBody, 'messageBody');
      return ctx.messageDispatch.dispatch({
        taskId: job.id,
        businessId: job.businessId,
        conversationId,
        kind: 'outreach',
        body,
      });
    }

    case 'send_preview': {
      const conversationId = asString(job.payload.conversationId, 'conversationId');
      const resolved = resolvePreviewDeployment(ctx, job.businessId, job.payload, 'preview');
      if ('skipped' in resolved) {
        return blockedDispatch(ctx, job.businessId, resolved.skipped);
      }

      const business = ctx.businesses.getByIdOrThrow(job.businessId);
      const body = renderTemplate(ctx.templates.preview, {
        businessName: business.name,
        url: resolved.url,
      });
      return ctx.messageDispatch.dispatch({
        taskId: job.id,
        businessId: job.businessId,
        conversationId,
        kind: 'preview',
        body,
      });
    }

    case 'reconcile_send': {
      return ctx.messageDispatch.reconcile({
        taskId: job.id,
        businessId: job.businessId,
        conversationId: asString(job.payload.conversationId, 'conversationId'),
        messageId: asString(job.payload.messageId, 'messageId'),
        attemptedAt: asString(job.payload.attemptedAt, 'attemptedAt'),
      });
    }

    default:
      throw new Error(`Unsupported outreach job '${job.name}'`);
  }
}

async function processFollowUp(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  if (job.name !== 'send_followup') {
    throw new Error(`Unsupported follow-up job '${job.name}'`);
  }

  const reason = job.payload.reason;
  if (reason !== 'no_reply' && reason !== 'scheduled' && reason !== 'preview_nudge') {
    throw new Error(`Unsupported follow-up reason '${String(reason)}'`);
  }

  const conversationId = asString(job.payload.conversationId, 'conversationId');

  if (reason === 'preview_nudge') {
    const resolved = resolvePreviewDeployment(
      ctx,
      job.businessId,
      job.payload,
      'preview_nudge',
    );
    if ('skipped' in resolved) {
      return blockedDispatch(ctx, job.businessId, resolved.skipped);
    }

    const business = ctx.businesses.getByIdOrThrow(job.businessId);
    const body = renderTemplate(ctx.templates.previewNudge, {
      businessName: business.name,
      url: resolved.url,
    });

    return ctx.messageDispatch.dispatch({
      taskId: job.id,
      businessId: job.businessId,
      conversationId,
      kind: 'followup',
      body,
      reason,
    });
  }

  return ctx.messageDispatch.dispatch({
    taskId: job.id,
    businessId: job.businessId,
    conversationId,
    kind: 'followup',
    body: asString(job.payload.messageBody, 'messageBody'),
    reason,
  });
}

async function processClassification(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  if (job.name !== 'classify_reply') {
    throw new Error(`Unsupported classification job '${job.name}'`);
  }

  return ctx.classification.classify({
    taskId: job.id,
    businessId: job.businessId,
    conversationId: asString(job.payload.conversationId, 'conversationId'),
    messageId: asString(job.payload.messageId, 'messageId'),
    messageText: asString(job.payload.messageText, 'messageText'),
  });
}

async function processResearch(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  if (job.name !== 'research_business') {
    throw new Error(`Unsupported research job '${job.name}'`);
  }
  return runAgentStage(ctx, job, 'research');
}

async function processDevelopment(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  if (job.name === 'design_website') return runAgentStage(ctx, job, 'design');
  if (job.name === 'develop_website') return runAgentStage(ctx, job, 'development');
  throw new Error(`Unsupported development job '${job.name}'`);
}

async function processDeployment(ctx: ServiceContext, job: ClaimedJob): Promise<unknown> {
  if (job.name !== 'deploy_site') {
    throw new Error(`Unsupported deployment job '${job.name}'`);
  }

  const run = ctx.pipelineRuns.findLatestForBusiness(job.businessId);
  if (!run) throw new Error(`No pipeline run for business '${job.businessId}'`);

  ctx.pipeline.ensureStageReady(run.id, 'deploy');

  return ctx.deployment.deploy({
    taskId: job.id,
    businessId: job.businessId,
    generationVersion: Number(job.payload.generationVersion ?? run.generationVersion),
    workspaceDir: asString(job.payload.workspaceDir, 'workspaceDir'),
    projectName: asString(job.payload.projectName, 'projectName'),
    scenario: run.scenario,
  });
}
