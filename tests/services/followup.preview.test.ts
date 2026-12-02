import { afterEach, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import type { DispatchResult } from '../../src/services/message-dispatch.service.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

/**
 * Phase 10 (§14): the deployed preview URL is announced by a durable send that
 * reads the URL from the deployment row, and is never sent when the deployment
 * is not a confirmed success or the recipient is not eligible.
 */
describe('preview follow-up', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  const PREVIEW_URL = 'https://preview.simulated.invalid/site';

  function deployedBusiness(
    options: { deploymentStatus?: string; url?: string | null } = {},
  ): {
    businessId: string;
    conversationId: string;
    deploymentId: string;
  } {
    const business = harness.seedBusiness({ status: 'deployed' });
    const conversation = harness.ctx.conversations.findOrCreate({
      businessId: business.id,
      provider: harness.providers.messaging.meta.name,
      providerChatId: business.phone,
      simulated: true,
      scenario: 'happy',
      now: harness.clock.now,
    });
    const deployment = harness.ctx.deployments.create({
      businessId: business.id,
      taskId: null,
      provider: harness.providers.deployment.meta.name,
      status: options.deploymentStatus ?? 'deployed',
      generationVersion: 1,
      simulated: true,
      url: options.url === undefined ? PREVIEW_URL : options.url,
      now: harness.clock.now,
    });

    return {
      businessId: business.id,
      conversationId: conversation.id,
      deploymentId: deployment.id,
    };
  }

  async function sendPreview(input: {
    businessId: string;
    conversationId: string;
    deploymentId: string;
  }): Promise<DispatchResult> {
    harness.ctx.outbox.publishTask({
      type: 'send_preview',
      businessId: input.businessId,
      idempotencyKey: `preview:test:${input.deploymentId}`,
      payload: {
        conversationId: input.conversationId,
        deploymentId: input.deploymentId,
      },
      maxAttempts: 1,
    });
    await harness.ctx.outbox.flush();

    const result = await harness.runNext('outreach');
    expect(result.ok).toBe(true);
    return result.output as DispatchResult;
  }

  it('sends the deployment URL as a persisted preview message', async () => {
    harness = createHarness();
    const { businessId, conversationId, deploymentId } = deployedBusiness();

    const result = await sendPreview({ businessId, conversationId, deploymentId });

    expect(result.status).toBe('sent');
    expect(result.messageId).not.toBeNull();

    const message = harness.ctx.messages.getByIdOrThrow(result.messageId!);
    expect(message).toMatchObject({ outboundKind: 'preview', deliveryStatus: 'sent' });
    expect(message.content).toContain(PREVIEW_URL);
    expect(message.content).toContain('Acme Dental');
    // The message must describe a real page, not a simulation artefact.
    expect(message.content).not.toContain('Simulated preview');

    // The durable attempt is the record that a send actually happened.
    expect(harness.ctx.sendAttempts.countForMessage(result.messageId!)).toBe(1);
    expect(harness.ctx.sendAttempts.countSentForMessage(result.messageId!)).toBe(1);

    const sent = harness.ctx.events
      .listForBusiness(businessId)
      .find((event) => event.type === 'message.sent');
    expect(sent?.payload).toMatchObject({ kind: 'preview', messageId: result.messageId });
  });

  it('uses the operator-configured message', async () => {
    harness = createHarness({
      previewMessageBody: 'Hello {{businessName}}, your sample is at {{url}}',
    });
    const { businessId, conversationId, deploymentId } = deployedBusiness();

    const result = await sendPreview({ businessId, conversationId, deploymentId });

    expect(result.status).toBe('sent');
    const message = harness.ctx.messages.getByIdOrThrow(result.messageId!);
    expect(message.content).toBe(`Hello Acme Dental, your sample is at ${PREVIEW_URL}`);
  });

  it('does not send when the deployment has no URL, and records the skip', async () => {
    harness = createHarness();
    const { businessId, conversationId, deploymentId } = deployedBusiness({
      deploymentStatus: 'failed',
      url: null,
    });

    const result = await sendPreview({ businessId, conversationId, deploymentId });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('deployment_not_ready');

    expect(
      harness.ctx.messages
        .listForConversation(conversationId)
        .some((message) => message.outboundKind === 'preview'),
    ).toBe(false);

    const skip = harness.ctx.events
      .listForBusiness(businessId)
      .find((event) => event.type === 'preview.skipped');
    expect(skip?.payload).toMatchObject({
      reason: 'deployment_not_ready',
      deploymentId,
      followUp: 'preview',
    });
  });

  it('does not send when the deployment does not exist', async () => {
    harness = createHarness();
    const { businessId, conversationId } = deployedBusiness();

    const result = await sendPreview({
      businessId,
      conversationId,
      deploymentId: 'dep_missing',
    });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('deployment_not_found');
    expect(
      harness.ctx.events
        .listForBusiness(businessId)
        .some((event) => event.type === 'preview.skipped'),
    ).toBe(true);
  });

  it('is blocked by opt-out and sends nothing', async () => {
    harness = createHarness();
    const { businessId, conversationId, deploymentId } = deployedBusiness();

    harness.ctx.outreach.optOut(businessId, 'requested_by_recipient');
    expect(harness.ctx.businesses.getByIdOrThrow(businessId).status).toBe('opted_out');

    const result = await sendPreview({ businessId, conversationId, deploymentId });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('suppressed');
    expect(harness.ctx.messages.listForConversation(conversationId)).toHaveLength(0);
    expect(harness.ctx.sendAttempts.countForMessage(result.messageId ?? 'none')).toBe(0);
  });

  it('sends the timed nudge with the stored URL and completes the business', async () => {
    harness = createHarness();
    const { businessId, conversationId, deploymentId } = deployedBusiness();

    harness.ctx.outbox.publishTask({
      type: 'send_followup',
      businessId,
      idempotencyKey: `preview_followup:${businessId}:1`,
      payload: { conversationId, reason: 'preview_nudge', deploymentId },
      maxAttempts: 1,
    });
    await harness.ctx.outbox.flush();

    const result = await harness.runNext('followup');
    expect(result.ok).toBe(true);
    const dispatch = result.output as DispatchResult;
    expect(dispatch.status).toBe('sent');

    const message = harness.ctx.messages.getByIdOrThrow(dispatch.messageId!);
    expect(message).toMatchObject({ outboundKind: 'followup', deliveryStatus: 'sent' });
    expect(message.content).toContain(PREVIEW_URL);

    expect(harness.ctx.businesses.getByIdOrThrow(businessId).status).toBe('completed');
  });

  it('requires a deployment id to schedule a nudge', async () => {
    harness = createHarness();
    const { businessId } = deployedBusiness();

    await expect(
      harness.ctx.followUps.schedule(businessId, { reason: 'preview_nudge' }),
    ).rejects.toThrow(/deployment/);
  });
});

describe('preview message configuration', () => {
  it('rejects a template without the URL placeholder', () => {
    expect(() => parseEnv({ PREVIEW_MESSAGE_TEMPLATE: 'Hi {{businessName}}, take a look.' })).toThrow(
      /\{\{url\}\}/,
    );
  });

  it('rejects a template without the business name', () => {
    expect(() => parseEnv({ PREVIEW_MESSAGE_TEMPLATE: 'Look: {{url}}' })).toThrow(
      /\{\{businessName\}\}/,
    );
  });

  it('keeps a valid operator template and treats blank as unset', () => {
    const custom = 'Hi {{businessName}}, your sample: {{url}}';
    expect(parseEnv({ PREVIEW_MESSAGE_TEMPLATE: custom }).PREVIEW_MESSAGE_TEMPLATE).toBe(custom);
    expect(parseEnv({ PREVIEW_MESSAGE_TEMPLATE: '   ' }).PREVIEW_MESSAGE_TEMPLATE).toBeUndefined();
  });
});
