import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { idempotencyKey } from '../../src/domain/task.js';
import type { SimulatedWhatsAppProvider } from '../../src/providers/simulation/simulated-whatsapp.provider.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

describe('simulated workflow — happy path', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  it('runs every stage through the real services, queue, and validators', async () => {
    harness = createHarness();
    const { ctx, clock } = harness;
    const business = harness.seedBusiness();

    const accepted = await ctx.outreach.accept(business.id, { scenario: 'happy' });
    expect(accepted.status).toBe('queued');
    expect(accepted.taskId).toMatch(/^tsk_/);

    await harness.drain();

    expect(ctx.businesses.getByIdOrThrow(business.id).status).toBe('awaiting_response');

    const conversation = ctx.conversations.getByIdOrThrow(accepted.conversationId);
    const outbound = ctx.messages
      .listForConversation(conversation.id)
      .filter((m) => m.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      outboundKind: 'outreach',
      deliveryStatus: 'sent',
      simulated: true,
    });

    const whatsapp = harness.providers.messaging as SimulatedWhatsAppProvider;
    expect(whatsapp.listSent()).toHaveLength(1);
    expect(whatsapp.listSent()[0]?.phone).toBe(business.phone);

    const inbound = await ctx.inbound.handleInbound({
      provider: harness.providers.messaging.meta.name,
      providerMessageId: 'wamid.test.happy.1',
      fromPhone: business.phone,
      text: 'Yes, I am interested. Please send me a sample.',
      messageType: 'text',
      receivedAt: clock.now,
      simulated: true,
      scenario: 'interested',
    });

    expect(inbound.status).toBe('accepted');
    expect(inbound.classificationTaskId).toMatch(/^tsk_/);

    await harness.drain();

    const run = ctx.pipelineRuns.findLatestForBusiness(business.id);
    expect(run).not.toBeNull();
    expect(run).toMatchObject({
      status: 'deployed',
      currentStage: 'deployed',
      generationVersion: 1,
      simulated: true,
      researchArtifact: 'research/research-package.json',
      designArtifact: 'design/design-package.json',
    });
    expect(run?.previewUrl).toMatch(/^https:\/\/preview\.simulated\.invalid\//);

    // The deployed site is the provided template with this business's identity
    // applied — not the template business's name, phone, or logo.
    const websiteHtml = await readFile(
      join(ctx.workspace.absolutePath(business.id), 'website', 'index.html'),
      'utf8',
    );
    expect(websiteHtml).toContain('Acme Dental');
    expect(websiteHtml).toContain('wa.me/2348031234567');
    expect(websiteHtml).not.toContain('Peniel');
    expect(websiteHtml).not.toContain('2348116777228');

    const research = ctx.researchPackages.findByRun(run!.id);
    expect(research).toMatchObject({
      status: 'complete',
      artifactPath: 'research/research-package.json',
      notesPath: 'research/notes.md',
      simulated: true,
    });
    expect(research?.missingInformation).toEqual([]);

    // Deployment, not completion: the preview nudge is still on its timer.
    expect(ctx.businesses.getByIdOrThrow(business.id).status).toBe('deployed');

    const deployments = ctx.deployments.listForBusiness(business.id);
    expect(deployments).toHaveLength(1);
    expect(deployments[0]).toMatchObject({ status: 'deployed', simulated: true });
    expect(deployments[0]?.url).toBe(run?.previewUrl);

    const messages = ctx.messages.listForConversation(conversation.id);
    const preview = messages.find((m) => m.outboundKind === 'preview');
    expect(preview).toMatchObject({ deliveryStatus: 'sent', simulated: true });
    expect(preview?.content).toContain(run?.previewUrl ?? '');

    expect(ctx.tasks.findByIdempotencyKey(idempotencyKey.preview(business.id, 1))?.status).toBe(
      'succeeded',
    );

    const followUpTask = ctx.tasks.findByIdempotencyKey(`preview_followup:${business.id}:1`);
    expect(followUpTask?.status).toBe('pending');

    // Before the timer, draining again sends nothing.
    await harness.drain();
    expect(ctx.businesses.getByIdOrThrow(business.id).status).toBe('deployed');

    clock.advance(60 * 60 * 1000 + 1);
    await harness.drain();

    expect(ctx.businesses.getByIdOrThrow(business.id).status).toBe('completed');

    const followUp = ctx.messages
      .listForConversation(conversation.id)
      .find((m) => m.outboundKind === 'followup');
    expect(followUp).toMatchObject({ deliveryStatus: 'sent', simulated: true });
    expect(followUp?.content).toContain('following up');

    const executions = ctx.executions.listForBusiness(business.id);
    expect(executions.map((e) => e.agentType).sort()).toEqual([
      'design',
      'development',
      'research',
    ]);
    expect(executions.every((e) => e.status === 'completed' && e.simulated)).toBe(true);

    // Every logical stage exists once and succeeded.
    const stageKeys = [
      idempotencyKey.outreach(business.id, 'default'),
      idempotencyKey.research(business.id, 1),
      idempotencyKey.design(business.id, 1),
      idempotencyKey.development(business.id, 1),
      idempotencyKey.deployment(business.id, 1),
      idempotencyKey.preview(business.id, 1),
      `preview_followup:${business.id}:1`,
    ];
    for (const key of stageKeys) {
      expect(ctx.tasks.findByIdempotencyKey(key)?.status, key).toBe('succeeded');
    }

    // Exactly one outbound message per logical send.
    const outboundKinds = ctx.messages
      .listForConversation(conversation.id)
      .filter((m) => m.direction === 'outbound')
      .map((m) => m.outboundKind)
      .sort();
    expect(outboundKinds).toEqual(['followup', 'outreach', 'preview']);

    // The simulated WhatsApp provider recorded the same three sends.
    expect(whatsapp.listSent()).toHaveLength(3);
  });
});
