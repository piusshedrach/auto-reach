import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { MessageRepository } from '../database/repositories/message.repository.js';
import type { BusinessStatus } from '../domain/lifecycle.js';
import { normalisePhone } from '../domain/phone.js';
import { idempotencyKey } from '../domain/task.js';
import { ConflictError } from '../errors.js';
import type { IncomingMessage } from '../providers/contracts.js';
import type { BusinessLifecycleService } from './business-lifecycle.service.js';
import type { OutboxService } from './outbox.service.js';

export interface InboundDeps {
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  events: EventRepository;
  clock?: () => Date;
}

export interface InboundResult {
  status: 'accepted' | 'duplicate' | 'unmatched' | 'ignored';
  messageId: string | null;
  businessId: string | null;
  conversationId: string | null;
  classificationTaskId: string | null;
  reason?: string;
}

const CLASSIFIABLE_STATUSES: readonly BusinessStatus[] = [
  'awaiting_response',
  'in_conversation',
  'deployed',
];

/**
 * Normalise, deduplicate, persist, then hand off.
 *
 * The listener path must stay short: no model call happens here. Classification
 * is a queue task, so a slow model never blocks the inbound webhook.
 */
export class InboundService {
  private readonly clock: () => Date;

  constructor(private readonly deps: InboundDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  async handleInbound(message: IncomingMessage): Promise<InboundResult> {
    const now = this.clock();

    const duplicate = this.deps.messages.findByProviderMessageId(message.providerMessageId);
    if (duplicate) {
      return {
        status: 'duplicate',
        messageId: duplicate.id,
        businessId: duplicate.businessId,
        conversationId: duplicate.conversationId,
        classificationTaskId: null,
      };
    }

    const phone = normalisePhone(message.fromPhone);
    if (!phone.ok) {
      const stored = this.storeUnmatched(message, now);
      return {
        status: 'unmatched',
        messageId: stored.id,
        businessId: null,
        conversationId: null,
        classificationTaskId: null,
        reason: `invalid_phone:${phone.reason}`,
      };
    }

    const candidates = this.deps.businesses.findByPhone(phone.e164);
    const business = candidates.find((row) => !isTerminal(row.status)) ?? candidates[0];

    if (!business) {
      const stored = this.storeUnmatched(message, now);
      return {
        status: 'unmatched',
        messageId: stored.id,
        businessId: null,
        conversationId: null,
        classificationTaskId: null,
        reason: 'unknown_sender',
      };
    }

    let conversation;
    try {
      conversation = this.deps.conversations.findOrCreate({
        businessId: business.id,
        provider: message.provider,
        providerChatId: phone.e164,
        simulated: message.simulated,
        scenario: message.scenario ?? 'happy',
        now,
      });
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
      const stored = this.storeUnmatched(message, now);
      return {
        status: 'unmatched',
        messageId: stored.id,
        businessId: null,
        conversationId: null,
        classificationTaskId: null,
        reason: 'conversation_conflict',
      };
    }

    let stored;
    try {
      stored = this.deps.messages.create({
        businessId: business.id,
        conversationId: conversation.id,
        providerMessageId: message.providerMessageId,
        direction: 'inbound',
        messageType: message.messageType,
        content: message.text,
        deliveryStatus: 'received',
        simulated: message.simulated,
        scenario: message.scenario ?? conversation.scenario,
        receivedAt: message.receivedAt,
      });
    } catch {
      // The unique index is the final dedupe guard against a concurrent event.
      const raced = this.deps.messages.findByProviderMessageId(message.providerMessageId);
      return {
        status: raced ? 'duplicate' : 'ignored',
        messageId: raced?.id ?? null,
        businessId: raced?.businessId ?? business.id,
        conversationId: raced?.conversationId ?? conversation.id,
        classificationTaskId: null,
      };
    }

    this.deps.conversations.touch(conversation.id, now);

    const status = business.status as BusinessStatus;
    if (!CLASSIFIABLE_STATUSES.includes(status)) {
      this.deps.events.record(business.id, 'message.received', {
        messageId: stored.id,
        providerMessageId: message.providerMessageId,
        classificationQueued: false,
        reason: `status:${status}`,
        simulated: message.simulated,
      });
      return {
        status: 'accepted',
        messageId: stored.id,
        businessId: business.id,
        conversationId: conversation.id,
        classificationTaskId: null,
        reason: `classification_not_applicable_from_${status}`,
      };
    }

    this.deps.lifecycle.apply(business.id, 'message.received');

    const published = this.deps.outbox.publishTask({
      type: 'classify_reply',
      businessId: business.id,
      idempotencyKey: idempotencyKey.classification(stored.id),
      payload: {
        conversationId: conversation.id,
        messageId: stored.id,
        messageText: message.text,
      },
      maxAttempts: 3,
    });

    this.deps.events.record(business.id, 'message.received', {
      messageId: stored.id,
      providerMessageId: message.providerMessageId,
      classificationTaskId: published.taskId,
      simulated: message.simulated,
    });

    await this.deps.outbox.flush();

    return {
      status: 'accepted',
      messageId: stored.id,
      businessId: business.id,
      conversationId: conversation.id,
      classificationTaskId: published.taskId,
    };
  }

  private storeUnmatched(message: IncomingMessage, now: Date) {
    try {
      return this.deps.messages.create({
        businessId: null,
        conversationId: null,
        providerMessageId: message.providerMessageId,
        direction: 'inbound',
        messageType: message.messageType,
        content: message.text,
        deliveryStatus: 'received',
        simulated: message.simulated,
        scenario: message.scenario ?? null,
        receivedAt: message.receivedAt ?? now,
      });
    } catch {
      const existing = this.deps.messages.findByProviderMessageId(message.providerMessageId);
      if (existing) return existing;
      throw new Error('Could not persist an unmatched inbound message');
    }
  }
}

function isTerminal(status: string): boolean {
  return ['suppressed', 'not_interested', 'opted_out', 'completed', 'closed'].includes(status);
}
