import { afterEach, describe, expect, it } from 'vitest';
import { idempotencyKey } from '../../src/domain/task.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

/**
 * A research package that parses but is missing information must be parked,
 * persisted as partial, and never allowed to enqueue design on its own.
 */
describe('research stage — human review', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  async function startResearch(scenario: string) {
    const business = harness.seedBusiness({ status: 'pipeline_pending' });
    const started = await harness.ctx.pipeline.start(business.id);
    harness.ctx.pipelineRuns.update(started.runId, { scenario });
    await harness.drainQueues(['research']);
    return { business, started };
  }

  it('parks a partial package instead of enqueueing design', async () => {
    harness = createHarness();
    const { business, started } = await startResearch('partial_research');
    const ctx = harness.ctx;

    const run = ctx.pipelineRuns.getByIdOrThrow(started.runId);
    expect(run.status).toBe('research_review');
    expect(run.currentStage).toBe('research');
    expect(run.lastError).toMatchObject({ code: 'human_review_requested' });

    const execution = ctx.executions
      .listForBusiness(business.id)
      .find((row) => row.agentType === 'research');
    expect(execution?.status).toBe('awaiting_review');
    expect(execution?.error).toMatchObject({ code: 'human_review_requested' });

    const research = ctx.researchPackages.findByRun(started.runId);
    expect(research).toMatchObject({
      status: 'partial',
      artifactPath: 'research/research-package.json',
      notesPath: 'research/notes.md',
      simulated: true,
    });
    expect(research?.missingInformation).toContain(
      'official website could not be verified',
    );

    // The agent finished and the task is not retried; design was never queued.
    expect(ctx.tasks.findById(started.taskId as string)?.status).toBe('succeeded');
    expect(ctx.tasks.findByIdempotencyKey(idempotencyKey.design(business.id, 1))).toBeNull();

    // Draining again does not advance the parked run.
    await harness.drain();
    expect(ctx.pipelineRuns.getByIdOrThrow(started.runId).status).toBe('research_review');
  });

  it('advances after a human approves the partial package', async () => {
    harness = createHarness();
    const { business, started } = await startResearch('partial_research');

    await harness.ctx.pipeline.approveResearch(started.runId);
    await harness.drain();

    const run = harness.ctx.pipelineRuns.getByIdOrThrow(started.runId);
    expect(run.status).toBe('deployed');
    expect(run.researchArtifact).toBe('research/research-package.json');
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('deployed');
  });

  it('honours a file-based review request from an agent without HTTP', async () => {
    harness = createHarness();
    const { started } = await startResearch('research_review_request');
    const ctx = harness.ctx;

    const run = ctx.pipelineRuns.getByIdOrThrow(started.runId);
    expect(run.status).toBe('research_review');
    expect(run.lastError).toMatchObject({
      code: 'human_review_requested',
      message: 'The simulation agent needs a human decision before design starts.',
    });

    const research = ctx.researchPackages.findByRun(started.runId);
    expect(research?.status).toBe('partial');
    expect(research?.missingInformation).toContain('confirm the official logo');
  });

  it('fails the run and parks the business when a human rejects it', async () => {
    harness = createHarness();
    const { business, started } = await startResearch('partial_research');

    await harness.ctx.pipeline.rejectResearch(started.runId, 'missing too much');
    await harness.drain();

    const run = harness.ctx.pipelineRuns.getByIdOrThrow(started.runId);
    expect(run.status).toBe('failed');
    expect(run.lastError).toMatchObject({ code: 'research_rejected' });
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('human_review');
  });
});
