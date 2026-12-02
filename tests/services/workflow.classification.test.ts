import { afterEach, describe, expect, it } from 'vitest';
import type { BusinessRow } from '../../src/database/schema/index.js';
import { createHarness, type WorkflowHarness } from '../helpers/workflow.js';

/**
 * Start a conversation and get the outreach message out. The business is left
 * in `awaiting_response`, which is the state every reply scenario begins from.
 */
async function startConversation(
  harness: WorkflowHarness,
): Promise<{ business: BusinessRow; conversationId: string }> {
  const business = harness.seedBusiness();
  const accepted = await harness.ctx.outreach.accept(business.id, { scenario: 'happy' });
  await harness.drain();
  expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('awaiting_response');
  return { business, conversationId: accepted.conversationId };
}

async function reply(
  harness: WorkflowHarness,
  business: BusinessRow,
  text: string,
  providerMessageId = `wamid.test.${Math.random().toString(36).slice(2)}`,
) {
  return harness.ctx.inbound.handleInbound({
    provider: harness.providers.messaging.meta.name,
    providerMessageId,
    fromPhone: business.phone,
    text,
    messageType: 'text',
    receivedAt: harness.clock.now,
    simulated: true,
  });
}

describe('simulated workflow — reply classifications', () => {
  let harness: WorkflowHarness;

  afterEach(async () => {
    await harness?.cleanup();
  });

  it('does not start research for an automated acknowledgement', async () => {
    harness = createHarness();
    const { business } = await startConversation(harness);

    const result = await reply(
      harness,
      business,
      'Thank you for your message. This is an automated reply; we will get back to you.',
    );
    expect(result.status).toBe('accepted');

    await harness.drain();

    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('awaiting_response');
    expect(harness.ctx.pipelineRuns.findLatestForBusiness(business.id)).toBeNull();
    expect(
      harness.ctx.tasks.listForBusiness(business.id).some((t) => t.type === 'research_business'),
    ).toBe(false);
  });

  it('does not start research or a follow-up for a rejection', async () => {
    harness = createHarness();
    const { business } = await startConversation(harness);

    await reply(harness, business, 'No thanks, not interested.');
    await harness.drain();

    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('not_interested');
    expect(harness.ctx.pipelineRuns.findLatestForBusiness(business.id)).toBeNull();
    expect(
      harness.ctx.tasks.listForBusiness(business.id).some((t) => t.type === 'send_followup'),
    ).toBe(false);
  });

  it('routes an ambiguous reply to human review', async () => {
    harness = createHarness();
    const { business } = await startConversation(harness);

    await reply(harness, business, 'Maybe, not sure yet. Hmm.');
    await harness.drain();

    const updated = harness.ctx.businesses.getByIdOrThrow(business.id);
    expect(updated.status).toBe('human_review');
    expect(updated.resumeState).toBe('in_conversation');
    expect(harness.ctx.pipelineRuns.findLatestForBusiness(business.id)).toBeNull();
  });

  it('persists an opt-out and blocks every later send', async () => {
    harness = createHarness();
    const { business, conversationId } = await startConversation(harness);

    await reply(harness, business, 'Please stop and remove me.');
    await harness.drain();

    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('opted_out');
    expect(harness.ctx.lifecycle.isSuppressed(business.phone)).toBe(true);

    const scheduled = await harness.ctx.followUps.schedule(business.id, {
      reason: 'preview_nudge',
      generationVersion: 1,
    });
    expect(scheduled.status).toBe('blocked');

    const dispatch = await harness.ctx.messageDispatch.dispatch({
      taskId: 'tsk_manual_followup_0001',
      businessId: business.id,
      conversationId,
      kind: 'followup',
      body: 'A message that must never be sent.',
      reason: 'preview_nudge',
    });
    expect(dispatch.status).toBe('blocked');
    expect(dispatch.reason).toBe('suppressed');

    harness.clock.advance(24 * 60 * 60 * 1000);
    await harness.drain();
    expect(
      harness.ctx.messages
        .listForConversation(conversationId)
        .some((m) => m.outboundKind === 'followup'),
    ).toBe(false);
  });

  it('cancels a pending follow-up when the recipient opts out', async () => {
    harness = createHarness();
    const { business, conversationId } = await startConversation(harness);

    await reply(harness, business, 'Please follow up next week.');
    await harness.drain();

    expect(harness.ctx.businesses.getByIdOrThrow(business.id).status).toBe('follow_up_later');
    const followUp = harness.ctx.tasks
      .listForBusiness(business.id)
      .find((t) => t.type === 'send_followup');
    expect(followUp?.status).toBe('pending');

    harness.ctx.outreach.optOut(business.id, 'requested_by_recipient');

    expect(harness.ctx.tasks.getByIdOrThrow(followUp!.id).status).toBe('cancelled');

    harness.clock.advance(25 * 60 * 60 * 1000);
    await harness.drain();

    expect(
      harness.ctx.messages
        .listForConversation(conversationId)
        .some((m) => m.outboundKind === 'followup'),
    ).toBe(false);
  });

  it('processes a duplicate inbound event once', async () => {
    harness = createHarness();
    const { business, conversationId } = await startConversation(harness);

    const event = {
      provider: harness.providers.messaging.meta.name,
      providerMessageId: 'wamid.test.duplicate.1',
      fromPhone: business.phone,
      text: 'Yes, I am interested.',
      messageType: 'text' as const,
      receivedAt: harness.clock.now,
      simulated: true,
    };

    const first = await harness.ctx.inbound.handleInbound(event);
    const second = await harness.ctx.inbound.handleInbound(event);

    expect(first.status).toBe('accepted');
    expect(second.status).toBe('duplicate');
    expect(second.messageId).toBe(first.messageId);

    await harness.drain();

    const inbound = harness.ctx.messages
      .listForConversation(conversationId)
      .filter((m) => m.direction === 'inbound');
    expect(inbound).toHaveLength(1);

    const classificationTasks = harness.ctx.tasks
      .listForBusiness(business.id)
      .filter((t) => t.type === 'classify_reply');
    expect(classificationTasks).toHaveLength(1);
  });
});
