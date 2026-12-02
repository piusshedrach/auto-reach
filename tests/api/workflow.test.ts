import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { idempotencyKey } from '../../src/domain/task.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

describe('workflow API', () => {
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

  it('reports simulation mode and the provider that produced each record', async () => {
    const response = await request(app).get('/api/simulation/status');

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ mode: 'simulation', simulated: true });
    expect(response.body.data.providers.messaging).toMatchObject({
      name: 'simulated-whatsapp',
      simulated: true,
      mode: 'simulation',
    });
    expect(response.body.data.providers.classification.simulated).toBe(true);
    expect(response.body.data.providers.deployment.simulated).toBe(true);
    expect(response.body.data.providers.agentRunner.simulated).toBe(true);
  });

  it('accepts outreach, sends it, and exposes the conversation', async () => {
    const business = harness.seedBusiness();

    const accepted = await request(app)
      .post(`/api/businesses/${business.id}/outreach`)
      .send({ scenario: 'happy' });

    expect(accepted.status).toBe(202);
    expect(accepted.body).toMatchObject({
      data: { businessId: business.id, status: 'queued' },
      simulated: true,
    });

    // The endpoint only queues. The worker is what sends.
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('outreach_pending');
    await harness.drain();

    const conversation = await request(app).get(`/api/businesses/${business.id}/conversation`);
    expect(conversation.status).toBe(200);
    expect(conversation.body.data.id).toBe(accepted.body.data.conversationId);
    expect(conversation.body.messages).toHaveLength(1);
    expect(conversation.body.messages[0]).toMatchObject({
      direction: 'outbound',
      outboundKind: 'outreach',
      deliveryStatus: 'sent',
      simulated: true,
    });
  });

  it('injects a reply and exposes the resulting pipeline run', async () => {
    const business = harness.seedBusiness();
    await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });
    await harness.drain();

    const inbound = await request(app).post('/api/simulation/inbound').send({
      fromPhone: business.phone,
      text: 'Yes, I am interested. Send me a sample.',
      scenario: 'interested',
      providerMessageId: 'wamid.api.test.1',
    });

    expect(inbound.status).toBe(202);
    expect(inbound.body.data).toMatchObject({ status: 'accepted', businessId: business.id });

    await harness.drain();

    const pipeline = await request(app).get(`/api/businesses/${business.id}/pipeline`);
    expect(pipeline.status).toBe(200);
    expect(pipeline.body.data.run).toMatchObject({
      businessId: business.id,
      status: 'deployed',
      simulated: true,
    });
    expect(pipeline.body.data.run.previewUrl).toMatch(/\.invalid\//);
    expect(pipeline.body.data.deployments).toHaveLength(1);
    expect(pipeline.body.data.executions).toHaveLength(3);

    const run = await request(app).get(`/api/pipeline-runs/${pipeline.body.data.run.id}`);
    expect(run.status).toBe(200);
    expect(run.body.data.run.id).toBe(pipeline.body.data.run.id);

    const tasks = await request(app).get(`/api/businesses/${business.id}/tasks`);
    expect(tasks.status).toBe(200);
    expect(tasks.body.data.some((t: { type: string }) => t.type === 'deploy_site')).toBe(true);
  });

  it('requires the execution-scoped token for callbacks', async () => {
    const business = harness.seedBusiness();
    await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });

    const task = harness.ctx.tasks.findByIdempotencyKey(
      idempotencyKey.outreach(business.id, 'default'),
    );
    expect(task).not.toBeNull();

    const started = await harness.ctx.execution.start({
      taskId: task!.id,
      businessId: business.id,
      agentRole: 'research',
      provider: harness.providers.agentRunner.meta.name,
      instructions: 'API callback test',
      workspaceDir: harness.ctx.workspace.absolutePath(business.id),
      context: {},
      timeoutMs: 60_000,
    });

    const detail = await request(app).get(`/api/agent-executions/${started.executionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.execution).toMatchObject({
      id: started.executionId,
      status: 'running',
      simulated: true,
    });

    const missing = await request(app)
      .post(`/api/agent-executions/${started.executionId}/complete`)
      .send({ status: 'failed', error: { code: 'x', message: 'x' } });
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('unauthorized');

    const wrong = await request(app)
      .post(`/api/agent-executions/${started.executionId}/complete`)
      .set('Authorization', 'Bearer not-the-token')
      .send({ status: 'failed', error: { code: 'x', message: 'x' } });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('unauthorized');

    const progress = await request(app)
      .post(`/api/agent-executions/${started.executionId}/progress`)
      .set('Authorization', `Bearer ${started.callbackToken}`)
      .send({ message: 'halfway there' });
    expect(progress.status).toBe(202);

    const failed = await request(app)
      .post(`/api/agent-executions/${started.executionId}/complete`)
      .set('Authorization', `Bearer ${started.callbackToken}`)
      .send({ status: 'failed', error: { code: 'agent_error', message: 'deliberate' } });
    expect(failed.status).toBe(200);
    expect(failed.body.data).toMatchObject({ status: 'failed', executionStatus: 'failed' });
  });

  it('lists unmatched inbound messages instead of dropping them', async () => {
    const response = await request(app).post('/api/simulation/inbound').send({
      fromPhone: '+2348099999999',
      text: 'Hello, who is this?',
      providerMessageId: 'wamid.api.test.unmatched',
    });

    expect(response.status).toBe(202);
    expect(response.body.data).toMatchObject({ status: 'unmatched', businessId: null });

    const unmatched = await request(app).get('/api/messages/unmatched');
    expect(unmatched.status).toBe(200);
    expect(unmatched.body.data).toHaveLength(1);
    expect(unmatched.body.data[0]).toMatchObject({
      providerMessageId: 'wamid.api.test.unmatched',
      businessId: null,
    });
  });
});
