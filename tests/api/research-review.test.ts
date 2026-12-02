import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { idempotencyKey } from '../../src/domain/task.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

describe('research review API', () => {
  let harness: WorkflowHarness;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    harness = createHarness();
    app = createApp({
      db: harness.db,
      queue: { driver: 'sqlite', status: 'up' },
      logger: pino({ level: 'silent' }),
      version: 'test',
      startedAt: new Date(),
      services: harness.ctx,
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  async function startResearchExecution() {
    const business = harness.seedBusiness({ status: 'pipeline_pending' });
    const started = await harness.ctx.pipeline.start(business.id);
    harness.ctx.pipeline.ensureStageReady(started.runId, 'research');

    const execution = await harness.ctx.execution.start({
      taskId: started.taskId as string,
      businessId: business.id,
      agentRole: 'research',
      provider: 'test-agent',
      instructions: 'Research the business.',
      workspaceDir: harness.ctx.workspace.absolutePath(business.id),
      context: { knownFacts: { name: business.name } },
    });

    return { business, started, execution };
  }

  it('accepts a review request from the execution token and parks the run', async () => {
    const { business, started, execution } = await startResearchExecution();

    const response = await request(app)
      .post(`/api/agent-executions/${execution.executionId}/review`)
      .set('Authorization', `Bearer ${execution.callbackToken}`)
      .send({ reason: 'conflicting logos', missingInformation: ['official logo'] });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ awaitingReview: true });

    expect(harness.ctx.executions.getByIdOrThrow(execution.executionId).status).toBe(
      'awaiting_review',
    );
    expect(harness.ctx.pipelineRuns.getByIdOrThrow(started.runId).status).toBe(
      'research_review',
    );
    expect(
      harness.ctx.tasks.findByIdempotencyKey(idempotencyKey.design(business.id, 1)),
    ).toBeNull();
  });

  it('rejects a review request without the execution token', async () => {
    const { execution } = await startResearchExecution();

    const response = await request(app)
      .post(`/api/agent-executions/${execution.executionId}/review`)
      .set('Authorization', 'Bearer not-the-token')
      .send({ reason: 'conflicting logos' });

    expect(response.status).toBe(401);
    expect(harness.ctx.executions.getByIdOrThrow(execution.executionId).status).toBe(
      'running',
    );
  });

  it('lets an operator approve the parked run through the pipeline route', async () => {
    const { business, started, execution } = await startResearchExecution();

    await request(app)
      .post(`/api/agent-executions/${execution.executionId}/review`)
      .set('Authorization', `Bearer ${execution.callbackToken}`)
      .send({ reason: 'conflicting logos' });

    const response = await request(app)
      .post(`/api/pipeline-runs/${started.runId}/review`)
      .send({ decision: 'approve' });

    expect(response.status).toBe(200);
    expect(response.body.data.run).toMatchObject({
      status: 'designing',
      currentStage: 'design',
    });
    expect(response.body.data.research).toBeNull();

    const designTask = harness.ctx.tasks.findByIdempotencyKey(
      idempotencyKey.design(business.id, 1),
    );
    expect(designTask?.status).toBe('pending');
  });

  it('persists the decision and supports requesting another attempt', async () => {
    const { business, started, execution } = await startResearchExecution();

    await request(app)
      .post(`/api/agent-executions/${execution.executionId}/review`)
      .set('Authorization', `Bearer ${execution.callbackToken}`)
      .send({ reason: 'sources conflict' });

    const response = await request(app)
      .post(`/api/pipeline-runs/${started.runId}/review`)
      .send({ decision: 'retry', note: 'try the official site again' });

    expect(response.status).toBe(200);
    expect(response.body.data.run).toMatchObject({
      status: 'researching',
      currentStage: 'research',
    });

    const decisions = response.body.data.reviews as Array<Record<string, unknown>>;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      type: 'review.decision',
      payload: { decision: 'retry', note: 'try the official site again', runId: started.runId },
    });

    const researchTask = harness.ctx.tasks
      .listForBusiness(business.id)
      .find((task) => task.type === 'research_business' && task.status === 'pending');
    expect(researchTask).toBeTruthy();
  });

  it('lets an operator reject the parked run, which parks the business', async () => {
    const { business, started, execution } = await startResearchExecution();

    await request(app)
      .post(`/api/agent-executions/${execution.executionId}/review`)
      .set('Authorization', `Bearer ${execution.callbackToken}`)
      .send({ reason: 'identity unclear' });

    const response = await request(app)
      .post(`/api/pipeline-runs/${started.runId}/review`)
      .send({ decision: 'reject', note: 'cannot verify identity' });

    expect(response.status).toBe(200);
    expect(response.body.data.run).toMatchObject({
      status: 'failed',
      lastError: { code: 'research_rejected' },
    });
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('human_review');
  });
});
