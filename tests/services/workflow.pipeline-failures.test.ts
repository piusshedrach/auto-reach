import { afterEach, describe, expect, it } from 'vitest';
import { idempotencyKey } from '../../src/domain/task.js';
import type { BusinessRow } from '../../src/database/schema/index.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

/**
 * Drive a business to the first agent stage with a scenario attached to the
 * conversation. The pipeline copies that scenario onto the run, which is how a
 * simulated agent knows which failure to produce.
 */
async function startPipeline(
  harness: WorkflowHarness,
  scenario: string,
): Promise<{ business: BusinessRow; conversationId: string }> {
  const business = harness.seedBusiness();
  const accepted = await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });
  await harness.drain();

  harness.ctx.conversations.setScenario(accepted.conversationId, scenario);

  await harness.ctx.inbound.handleInbound({
    provider: harness.providers.messaging.meta.name,
    providerMessageId: `wamid.test.${scenario}`,
    fromPhone: business.phone,
    text: 'Yes, I am interested. Send me a sample.',
    messageType: 'text',
    receivedAt: harness.clock.now,
    simulated: true,
    scenario: 'interested',
  });

  await harness.drainQueues(['classification']);
  expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('in_pipeline');

  return { business, conversationId: accepted.conversationId };
}

function researchExecution(harness: WorkflowHarness, businessId: string) {
  return harness.ctx.executions
    .listForBusiness(businessId)
    .find((e) => e.agentType === 'research');
}

function designExecution(harness: WorkflowHarness, businessId: string) {
  return harness.ctx.executions.listForBusiness(businessId).find((e) => e.agentType === 'design');
}

describe('simulated workflow — stage failures', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  it('blocks pre-design when the research artifact is invalid', async () => {
    harness = createHarness();
    const { business } = await startPipeline(harness, 'invalid_research');

    const result = await harness.runNext('research');
    expect(result.ok).toBe(false);

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('research_failed');
    expect(run?.stageAttempts).toBe(1);
    expect(run?.lastError).toMatchObject({ code: 'invalid_artifact' });

    const execution = researchExecution(harness, business.id);
    expect(execution?.status).toBe('failed');
    expect(execution?.error).toMatchObject({ code: 'invalid_artifact' });

    expect(harness.ctx.tasks.findByIdempotencyKey(idempotencyKey.design(business.id, 1))).toBeNull();
    expect(designExecution(harness, business.id)).toBeUndefined();
  });

  it.each(['missing_design', 'invalid_design'] as const)(
    'blocks development when the design artifact is %s',
    async (scenario) => {
      harness = createHarness();
      const { business } = await startPipeline(harness, scenario);

      await harness.drainQueues(['research']);

      const result = await harness.runNext('development');
      expect(result.ok).toBe(false);

      const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
      expect(run?.status).toBe('design_failed');
      expect(run?.stageAttempts).toBe(1);

      const execution = designExecution(harness, business.id);
      expect(execution?.status).toBe('failed');
      expect(execution?.error).toMatchObject({ code: 'invalid_artifact' });

      expect(
        harness.ctx.tasks.findByIdempotencyKey(idempotencyKey.development(business.id, 1)),
      ).toBeNull();
    },
  );

  it('blocks deployment when the website build fails', async () => {
    harness = createHarness();
    const { business } = await startPipeline(harness, 'failed_build');

    await harness.drainQueues(['research']);

    expect((await harness.runNext('development')).ok).toBe(true); // design
    const build = await harness.runNext('development'); // development
    expect(build.ok).toBe(false);

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('development_failed');
    expect(run?.stageAttempts).toBe(1);

    const execution = harness.ctx.executions
      .listForBusiness(business.id)
      .find((e) => e.agentType === 'development');
    expect(execution?.status).toBe('failed');
    expect(execution?.error).toMatchObject({ code: 'invalid_artifact' });

    expect(
      harness.ctx.tasks.findByIdempotencyKey(idempotencyKey.deployment(business.id, 1)),
    ).toBeNull();
  });

  it('does not send a preview or schedule a follow-up when deployment fails', async () => {
    harness = createHarness();
    const { business, conversationId } = await startPipeline(harness, 'failed_deployment');

    await harness.drainQueues(['research']);
    expect((await harness.runNext('development')).ok).toBe(true); // design
    expect((await harness.runNext('development')).ok).toBe(true); // development

    const deploy = await harness.runNext('deployment');
    expect(deploy.ok).toBe(true); // the service reports failure, it does not throw

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('deployment_failed');
    expect(run?.previewUrl).toBeNull();

    const deployments = harness.ctx.deployments.listForBusiness(business.id);
    expect(deployments).toHaveLength(1);
    expect(deployments[0]).toMatchObject({ status: 'failed', simulated: true });

    expect(harness.ctx.tasks.findByIdempotencyKey(idempotencyKey.preview(business.id, 1))).toBeNull();
    expect(
      harness.ctx.tasks.findByIdempotencyKey(`preview_followup:${business.id}:1`),
    ).toBeNull();
    expect(
      harness.ctx.messages
        .listForConversation(conversationId)
        .some((m) => m.outboundKind === 'preview' || m.outboundKind === 'followup'),
    ).toBe(false);

    // Still recoverable: the run schedules a deploy retry, so the business is
    // not parked for a human yet.
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('in_pipeline');
  });

  it('marks a timed-out agent as timed_out and schedules a retry', async () => {
    harness = createHarness();
    const { business } = await startPipeline(harness, 'agent_timeout');

    const result = await harness.runNext('research');
    expect(result.ok).toBe(true); // the runner returned a failure result

    const execution = researchExecution(harness, business.id);
    expect(execution?.status).toBe('timed_out');
    expect(execution?.error).toMatchObject({ code: 'timeout' });

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('research_failed');
    expect(run?.stageAttempts).toBe(1);
  });

  it('marks a cancelled agent as cancelled and parks the business', async () => {
    harness = createHarness();
    const { business } = await startPipeline(harness, 'agent_cancel');

    const result = await harness.runNext('research');
    expect(result.ok).toBe(true);

    const execution = researchExecution(harness, business.id);
    expect(execution?.status).toBe('cancelled');
    expect(execution?.error).toMatchObject({ code: 'cancelled' });

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('failed');

    const updated = harness.ctx.businesses.getByIdOrThrow(business.id);
    expect(updated.status).toBe('human_review');
    expect(updated.resumeState).toBe('in_pipeline');
  });

  it('marks a process that exits without a callback as completion_missing', async () => {
    harness = createHarness();
    const { business } = await startPipeline(harness, 'agent_no_callback');

    const result = await harness.runNext('research');
    expect(result.ok).toBe(true);

    const execution = researchExecution(harness, business.id);
    expect(execution?.status).toBe('running');

    const reaped = await harness.ctx.execution.reapStale(
      new Date(harness.clock.now.getTime() + 10 * 60 * 1000),
    );
    expect(reaped).toBe(1);

    const after = harness.ctx.executions.getByIdOrThrow(execution!.id);
    expect(after.status).toBe('timed_out');
    expect(after.error).toMatchObject({ code: 'completion_missing' });

    const run = harness.ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run?.status).toBe('research_failed');
  });
});
