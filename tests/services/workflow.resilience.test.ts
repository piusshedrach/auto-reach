import { afterEach, describe, expect, it } from 'vitest';
import { createProviders } from '../../src/providers/registry.js';
import type { SimulatedWhatsAppProvider } from '../../src/providers/simulation/simulated-whatsapp.provider.js';
import { createServiceContext } from '../../src/services/context.js';
import { idempotencyKey } from '../../src/domain/task.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

function outbound(harness: WorkflowHarness, conversationId: string) {
  return harness.ctx.messages
    .listForConversation(conversationId)
    .filter((m) => m.direction === 'outbound');
}

describe('simulated workflow — resilience', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  it('does not duplicate a send when a worker crashes after the side effect', async () => {
    harness = createHarness();
    const business = harness.seedBusiness();
    const accepted = await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });

    const first = await harness.claimNext('outreach');
    expect(first).not.toBeNull();

    const sent = await harness.process(first!);
    expect(sent).toMatchObject({ status: 'sent' });

    // Crash after the provider call, before the task is acknowledged.
    await harness.driver.fail(first!.id, first!.leaseToken, {
      code: 'worker_crash',
      message: 'process exited after the provider call',
      retryable: true,
    });

    harness.clock.advance(30_000);

    const retry = await harness.claimNext('outreach');
    expect(retry?.id).toBe(first!.id);
    const replay = await harness.process(retry!);
    expect(replay).toMatchObject({ status: 'already_sent' });
    await harness.driver.complete(retry!.id, retry!.leaseToken, replay);

    const whatsapp = harness.providers.messaging as SimulatedWhatsAppProvider;
    expect(whatsapp.listSent()).toHaveLength(1);

    const messages = outbound(harness, accepted.conversationId);
    expect(messages).toHaveLength(1);
    expect(harness.ctx.sendAttempts.countForMessage(messages[0]!.id)).toBe(1);
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('awaiting_response');
  });

  it('reconciles an uncertain send instead of re-sending it', async () => {
    harness = createHarness();
    const business = harness.seedBusiness();
    const accepted = await harness.ctx.outreach.accept(business.id, {
      scenario: 'uncertain_send',
    });

    await harness.drainQueues(['outreach']);

    let messages = outbound(harness, accepted.conversationId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ deliveryStatus: 'uncertain', outboundKind: 'outreach' });
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('outreach_pending');

    const reconcile = harness.ctx.tasks.findByIdempotencyKey(
      idempotencyKey.reconcile(messages[0]!.id),
    );
    expect(reconcile?.status).toBe('pending');

    harness.clock.advance(5_000);
    await harness.drainQueues(['outreach']);

    messages = outbound(harness, accepted.conversationId);
    expect(messages[0]?.deliveryStatus).toBe('sent');
    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('awaiting_response');

    const whatsapp = harness.providers.messaging as SimulatedWhatsAppProvider;
    expect(whatsapp.listSent()).toHaveLength(1);
    expect(harness.ctx.sendAttempts.countForMessage(messages[0]!.id)).toBe(1);
  });

  it('advances once when the same completion callback is replayed', async () => {
    harness = createHarness();
    const business = harness.seedBusiness();

    const accepted = await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });
    await harness.drain();

    await harness.ctx.inbound.handleInbound({
      provider: harness.providers.messaging.meta.name,
      providerMessageId: 'wamid.test.replay.1',
      fromPhone: business.phone,
      text: 'Yes, I am interested.',
      messageType: 'text',
      receivedAt: harness.clock.now,
      simulated: true,
      scenario: 'interested',
    });
    await harness.drain();

    const research = harness.ctx.executions
      .listForBusiness(business.id)
      .find((e) => e.agentType === 'research');
    expect(research?.status).toBe('completed');

    const token = harness.agentRunner.callbackToken(research!.id);
    expect(token).toBeTruthy();

    const beforeTasks = harness.ctx.tasks.listForBusiness(business.id).length;
    const beforeExecutions = harness.ctx.executions.listForBusiness(business.id).length;

    const replay = await harness.ctx.execution.complete(research!.id, token!, {
      executionId: research!.id,
      status: 'completed',
      artifacts: ['research/research-package.json'],
    });

    expect(replay.status).toBe('already_terminal');
    expect(replay.executionStatus).toBe('completed');
    expect(harness.ctx.tasks.listForBusiness(business.id)).toHaveLength(beforeTasks);
    expect(harness.ctx.executions.listForBusiness(business.id)).toHaveLength(beforeExecutions);

    // The run is unchanged and still deployed.
    expect(
      harness.ctx.pipelineRuns.findLatestForBusiness(business.id)?.status,
    ).toBe('deployed');
    expect(accepted.conversationId).toMatch(/^cnv_/);
  });

  it('publishes a pending outbox row exactly once after a restart', async () => {
    harness = createHarness();
    const business = harness.seedBusiness();

    const published = harness.ctx.outbox.publishTask({
      type: 'send_outreach',
      businessId: business.id,
      idempotencyKey: 'restart:outbox:1',
      payload: {
        conversationId: 'cnv_restart_0001',
        messageBody: 'A message queued before the restart.',
      },
    });

    expect(harness.ctx.tasks.findByIdempotencyKey('restart:outbox:1')).toBeNull();

    // A fresh service graph over the same durable database and queue.
    const providers = createProviders({ mode: 'simulation', clock: harness.clock.nowFn });
    const restarted = createServiceContext({
      db: harness.db,
      driver: harness.driver,
      providers,
      workspaceRoot: harness.workspaceRoot,
      callbackBaseUrl: 'http://127.0.0.1:3000',
      clock: harness.clock.nowFn,
    });

    await restarted.outbox.flush();
    await restarted.outbox.flush();

    const task = restarted.tasks.findByIdempotencyKey('restart:outbox:1');
    expect(task?.id).toBe(published.taskId);

    const count = harness.db.sqlite
      .prepare('SELECT COUNT(*) AS n FROM tasks WHERE idempotency_key = ?')
      .get('restart:outbox:1') as { n: number };
    expect(count.n).toBe(1);
  });

  it('reaps an execution left running by a previous process', async () => {
    harness = createHarness();
    const business = harness.seedBusiness();

    const published = harness.ctx.outbox.publishTask({
      type: 'send_outreach',
      businessId: business.id,
      idempotencyKey: 'restart:execution:1',
      payload: { conversationId: 'cnv_restart_0002', messageBody: 'queued work' },
    });
    await harness.ctx.outbox.flush();

    const started = await harness.ctx.execution.start({
      taskId: published.taskId,
      businessId: business.id,
      agentRole: 'research',
      provider: harness.providers.agentRunner.meta.name,
      instructions: 'This process is about to die.',
      workspaceDir: harness.ctx.workspace.absolutePath(business.id),
      context: {},
      timeoutMs: 1_000,
    });

    expect(harness.ctx.executions.getByIdOrThrow(started.executionId).status).toBe('running');

    harness.clock.advance(2_000);

    const providers = createProviders({ mode: 'simulation', clock: harness.clock.nowFn });
    const restarted = createServiceContext({
      db: harness.db,
      driver: harness.driver,
      providers,
      workspaceRoot: harness.workspaceRoot,
      callbackBaseUrl: 'http://127.0.0.1:3000',
      clock: harness.clock.nowFn,
    });

    const reaped = await restarted.execution.reapStale();
    expect(reaped).toBe(1);

    const execution = restarted.executions.getByIdOrThrow(started.executionId);
    expect(execution.status).toBe('timed_out');
    expect(execution.error).toMatchObject({ code: 'completion_missing' });
  });
});
