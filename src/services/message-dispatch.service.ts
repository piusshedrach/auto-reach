import type {
  BusinessRepository,
} from '../database/repositories/business.repository.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { MessageRepository } from '../database/repositories/message.repository.js';
import type { SendAttemptRepository } from '../database/repositories/send-attempt.repository.js';
import type { TaskRepository } from '../database/repositories/task.repository.js';
import type { BusinessStatus } from '../domain/lifecycle.js';
import { idempotencyKey } from '../domain/task.js';
import { ConflictError, ValidationError } from '../errors.js';
import type { MessagingProvider, OutboundKind, SendMessageResult } from '../providers/contracts.js';
import { deterministicId } from '../utils/hash.js';
import type { BusinessLifecycleService } from './business-lifecycle.service.js';
import type { OutboxService } from './outbox.service.js';

export interface MessageDispatchDeps {
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  sendAttempts: SendAttemptRepository;
  tasks: TaskRepository;
  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  events: EventRepository;
  messaging: MessagingProvider;
  simulated: boolean;
  clock?: () => Date;
  retryDelayMs?: number;
  reconcileDelayMs?: number;
}

export interface DispatchInput {
  taskId: string;
  businessId: string;
  conversationId: string;
  kind: OutboundKind;
  body: string;
  reason?: 'no_reply' | 'scheduled' | 'preview_nudge';
  scenario?: string | null;
}

export interface DispatchResult {
  status: 'sent' | 'failed' | 'uncertain' | 'blocked' | 'already_sent';
  messageId: string | null;
  providerMessageId: string | null;
  businessStatus: BusinessStatus;
  simulated: boolean;
  reason?: string;
}

/**
 * The one outbound-send path. Outreach, follow-up, and preview all go through
 * it so suppression, attempt recording, idempotency, and lifecycle effects
 * cannot drift between message types.
 */
export class MessageDispatchService {
  private readonly clock: () => Date;
  private readonly retryDelayMs: number;
  private readonly reconcileDelayMs: number;

  constructor(private readonly deps: MessageDispatchDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.retryDelayMs = deps.retryDelayMs ?? 30_000;
    this.reconcileDelayMs = deps.reconcileDelayMs ?? 5_000;
  }

  async dispatch(input: DispatchInput): Promise<DispatchResult> {
    const now = this.clock();
    const business = this.deps.businesses.getByIdOrThrow(input.businessId);
    const conversation = this.deps.conversations.getByIdOrThrow(input.conversationId);

    if (conversation.businessId !== business.id) {
      throw new ValidationError('Conversation does not belong to the business', {
        businessId: business.id,
        conversationId: conversation.id,
      });
    }

    // Suppression is checked before every automated send, not just at import.
    if (this.deps.lifecycle.isSuppressed(business.phone)) {
      this.cancelPending(business.id, 'recipient is suppressed');
      return {
        status: 'blocked',
        messageId: null,
        providerMessageId: null,
        businessStatus: business.status as BusinessStatus,
        simulated: this.deps.simulated,
        reason: 'suppressed',
      };
    }

    // Idempotency comes before eligibility. A worker that crashes after the
    // provider call but before acknowledging the task will re-run this method;
    // by then the business has moved to `awaiting_response`, so an eligibility
    // check would wrongly report `blocked` for a message that was already sent.
    const messageId = deterministicId('msg', input.taskId);
    let message = this.deps.messages.findById(messageId);

    if (message?.deliveryStatus === 'sent') {
      return {
        status: 'already_sent',
        messageId,
        providerMessageId: message.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: message.simulated,
      };
    }

    const eligibility = this.ensureEligible(business.id, input);
    if (eligibility !== null) {
      return {
        status: 'blocked',
        messageId: null,
        providerMessageId: null,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: this.deps.simulated,
        reason: eligibility,
      };
    }

    if (!message) {
      message = this.deps.messages.create({
        id: messageId,
        businessId: business.id,
        conversationId: conversation.id,
        direction: 'outbound',
        messageType: 'text',
        taskId: input.taskId,
        outboundKind: input.kind,
        content: input.body,
        deliveryStatus: 'pending',
        simulated: this.deps.simulated,
        scenario: input.scenario ?? conversation.scenario,
        sentAt: null,
      });
    }

    if (this.deps.sendAttempts.countSentForMessage(messageId) > 0) {
      this.deps.messages.markSent(messageId, message.providerMessageId, now);
      return {
        status: 'already_sent',
        messageId,
        providerMessageId: message.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: message.simulated,
      };
    }

    const attemptNumber = this.deps.sendAttempts.countForMessage(messageId) + 1;
    const attempt = this.deps.sendAttempts.create({
      messageId,
      businessId: business.id,
      provider: this.deps.messaging.meta.name,
      attempt: attemptNumber,
      status: 'pending',
      simulated: this.deps.simulated,
      scenario: input.scenario ?? conversation.scenario,
      now,
    });

    const scenario = input.scenario ?? conversation.scenario ?? undefined;
    let result: SendMessageResult;
    try {
      result = await this.deps.messaging.sendMessage({
        businessId: business.id,
        conversationId: conversation.id,
        phone: business.phone,
        body: input.body,
        // Per-attempt key: a crash-retry of the same attempt is deduplicated,
        // while a deliberate retry after a failure is a new send.
        idempotencyKey: `${messageId}:a${attemptNumber}`,
        messageId,
        kind: input.kind,
        scenario,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.sendAttempts.update(attempt.id, {
        status: 'uncertain',
        error: { code: 'provider_exception', message },
      });
      this.deps.messages.markDelivery(messageId, 'uncertain');
      this.publishReconcile(business.id, conversation.id, messageId, now);
      this.deps.events.record(business.id, 'message.uncertain', {
        messageId,
        taskId: input.taskId,
        provider: this.deps.messaging.meta.name,
        error: message,
      });
      await this.deps.outbox.flush();
      return {
        status: 'uncertain',
        messageId,
        providerMessageId: null,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: this.deps.simulated,
        reason: 'provider_exception',
      };
    }

    if (result.status === 'sent') {
      this.deps.sendAttempts.update(attempt.id, {
        status: 'sent',
        providerMessageId: result.providerMessageId,
      });
      this.deps.messages.markSent(messageId, result.providerMessageId, result.sentAt ?? now);
      this.applySentTransition(business.id, input);
      this.deps.events.record(business.id, 'message.sent', {
        messageId,
        taskId: input.taskId,
        kind: input.kind,
        provider: result.provider,
        providerMessageId: result.providerMessageId,
        simulated: result.simulated,
      });
      await this.deps.outbox.flush();
      return {
        status: 'sent',
        messageId,
        providerMessageId: result.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: result.simulated,
      };
    }

    if (result.status === 'uncertain') {
      this.deps.sendAttempts.update(attempt.id, {
        status: 'uncertain',
        providerMessageId: result.providerMessageId,
        error: result.error ?? null,
      });
      this.deps.messages.markDelivery(messageId, 'uncertain');
      this.publishReconcile(business.id, conversation.id, messageId, now);
      this.deps.events.record(business.id, 'message.uncertain', {
        messageId,
        taskId: input.taskId,
        provider: result.provider,
        providerMessageId: result.providerMessageId,
        simulated: result.simulated,
      });
      await this.deps.outbox.flush();
      return {
        status: 'uncertain',
        messageId,
        providerMessageId: result.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
        simulated: result.simulated,
      };
    }

    // Failed.
    this.deps.sendAttempts.update(attempt.id, {
      status: 'failed',
      providerMessageId: result.providerMessageId,
      error: result.error ?? { code: 'send_failed', message: 'Provider reported failure' },
    });
    this.deps.messages.markDelivery(messageId, 'failed');

    if (input.kind === 'outreach') {
      const transition = this.deps.lifecycle.apply(business.id, 'outreach.failed');
      if (transition.to === 'outreach_failed') {
        this.deps.outbox.publishTask({
          type: 'send_outreach',
          businessId: business.id,
          idempotencyKey: `${idempotencyKey.outreach(business.id, 'default')}:retry:${attemptNumber + 1}`,
          payload: { conversationId: conversation.id, messageBody: input.body },
          delayMs: this.retryDelayMs,
          maxAttempts: 1,
        });
      }
    }

    this.deps.events.record(business.id, 'message.failed', {
      messageId,
      taskId: input.taskId,
      kind: input.kind,
      provider: result.provider,
      error: result.error ?? null,
      simulated: result.simulated,
    });
    await this.deps.outbox.flush();

    return {
      status: 'failed',
      messageId,
      providerMessageId: result.providerMessageId,
      businessStatus: this.deps.businesses.getByIdOrThrow(business.id).status as BusinessStatus,
      simulated: result.simulated,
      reason: result.error?.code,
    };
  }

  /** Reconciliation path: query the provider instead of re-sending. */
  async reconcile(input: {
    taskId: string;
    businessId: string;
    messageId: string;
    conversationId: string;
    attemptedAt: string;
  }): Promise<DispatchResult> {
    const message = this.deps.messages.getByIdOrThrow(input.messageId);
    if (message.deliveryStatus === 'sent') {
      return {
        status: 'already_sent',
        messageId: message.id,
        providerMessageId: message.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(input.businessId).status as BusinessStatus,
        simulated: message.simulated,
      };
    }

    const uncertain = this.deps.sendAttempts
      .findByMessageAndAttempt(message.id, this.deps.sendAttempts.countForMessage(message.id))
      ?.providerMessageId;

    if (!uncertain) {
      throw new ConflictError('No provider message id is available to reconcile', {
        messageId: input.messageId,
        attemptedAt: input.attemptedAt,
      });
    }

    const result = await this.deps.messaging.queryMessage(uncertain);
    if (!result) {
      throw new ConflictError('Provider has no record of the message yet', {
        messageId: input.messageId,
        providerMessageId: uncertain,
      });
    }

    if (result.status === 'uncertain') {
      throw new ConflictError('Provider still reports the send as uncertain', {
        messageId: input.messageId,
      });
    }

    if (result.status === 'sent') {
      this.deps.messages.markSent(message.id, result.providerMessageId, result.sentAt ?? this.clock());
      const kind = (message.outboundKind ?? 'outreach') as OutboundKind;
      this.applySentTransition(input.businessId, {
        taskId: input.taskId,
        businessId: input.businessId,
        conversationId: input.conversationId,
        kind,
        body: message.content ?? '',
      });
      this.deps.events.record(input.businessId, 'message.reconciled', {
        messageId: message.id,
        status: 'sent',
        providerMessageId: result.providerMessageId,
        simulated: result.simulated,
      });
      return {
        status: 'sent',
        messageId: message.id,
        providerMessageId: result.providerMessageId,
        businessStatus: this.deps.businesses.getByIdOrThrow(input.businessId).status as BusinessStatus,
        simulated: result.simulated,
      };
    }

    this.deps.messages.markDelivery(message.id, 'failed');
    this.deps.events.record(input.businessId, 'message.reconciled', {
      messageId: message.id,
      status: 'failed',
      simulated: result.simulated,
    });
    return {
      status: 'failed',
      messageId: message.id,
      providerMessageId: result.providerMessageId,
      businessStatus: this.deps.businesses.getByIdOrThrow(input.businessId).status as BusinessStatus,
      simulated: result.simulated,
      reason: result.error?.code,
    };
  }

  /**
   * Transition the business into the state that matches the message kind.
   * A preview is evidence of a deployment, not a new lifecycle step.
   */
  private applySentTransition(businessId: string, input: DispatchInput): void {
    const business = this.deps.businesses.getByIdOrThrow(businessId);

    if (input.kind === 'outreach') {
      this.deps.lifecycle.apply(businessId, 'outreach.sent');
      return;
    }

    if (input.kind === 'followup') {
      if (business.status === 'deployed' || input.reason === 'preview_nudge') {
        this.deps.lifecycle.apply(businessId, 'followup.sent');
        return;
      }
      if (business.status === 'outreach_pending') {
        this.deps.lifecycle.apply(businessId, 'outreach.sent');
      }
    }
  }

  /**
   * Apply the transitions that must precede a send, and report why a send is
   * not allowed. Returns `null` when the send may proceed.
   */
  private ensureEligible(businessId: string, input: DispatchInput): string | null {
    const business = this.deps.businesses.getByIdOrThrow(businessId);

    if (input.kind === 'preview') {
      return business.status === 'in_pipeline' || business.status === 'deployed'
        ? null
        : `preview_not_allowed_from_${business.status}`;
    }

    if (input.kind === 'followup' && input.reason === 'scheduled') {
      if (business.status === 'follow_up_later') {
        try {
          this.deps.lifecycle.apply(businessId, 'followup.due');
        } catch {
          return 'followup_not_due';
        }
      }
      const after = this.deps.businesses.getByIdOrThrow(businessId);
      return after.status === 'outreach_pending' ? null : `followup_not_allowed_from_${after.status}`;
    }

    // A preview nudge is the one follow-up allowed after deployment. Sending it
    // is what moves the business from `deployed` to `completed`.
    if (input.kind === 'followup' && input.reason === 'preview_nudge') {
      return business.status === 'deployed'
        ? null
        : `preview_nudge_not_allowed_from_${business.status}`;
    }

    if (business.status === 'outreach_pending') return null;

    if (business.status === 'outreach_failed') {
      try {
        this.deps.lifecycle.apply(businessId, 'outreach.retry');
        return null;
      } catch {
        return 'retry_exhausted';
      }
    }

    return `outreach_not_allowed_from_${business.status}`;
  }

  private publishReconcile(
    businessId: string,
    conversationId: string,
    messageId: string,
    at: Date,
  ): void {
    this.deps.outbox.publishTask({
      type: 'reconcile_send',
      businessId,
      idempotencyKey: idempotencyKey.reconcile(messageId),
      payload: {
        conversationId,
        messageId,
        attemptedAt: at.toISOString(),
      },
      delayMs: this.reconcileDelayMs,
      maxAttempts: 3,
    });
  }

  private cancelPending(businessId: string, reason: string): void {
    try {
      this.deps.lifecycle.apply(businessId, 'optout.detected');
    } catch {
      // Already terminal; suppression is still authoritative.
    }
    this.deps.tasks.cancelPendingForBusiness(businessId, reason);
  }
}
