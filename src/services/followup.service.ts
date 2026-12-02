import { renderTemplate, type MessageTemplate } from '../config/outreach.js';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import { ValidationError } from '../errors.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { BusinessStatus } from '../domain/lifecycle.js';
import { idempotencyKey } from '../domain/task.js';
import type { MessagingProvider } from '../providers/contracts.js';
import type { OutboxService } from './outbox.service.js';

export interface FollowUpDeps {
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  events: EventRepository;
  outbox: OutboxService;
  messaging: MessagingProvider;
  template: MessageTemplate;
  simulated: boolean;
  clock?: () => Date;
  scheduledDelayMs?: number;
  previewDelayMs?: number;
}

export interface ScheduleFollowUpInput {
  reason: 'scheduled' | 'preview_nudge';
  generationVersion?: number;
  delayMs?: number;
  conversationId?: string;
  /**
   * The deployment the nudge announces. Required for `preview_nudge`: the
   * worker reads the URL from this row at send time, so a nudge can never carry
   * a URL the deployment database does not agree with.
   */
  deploymentId?: string;
}

export interface ScheduleFollowUpResult {
  status: 'scheduled' | 'blocked';
  taskId: string | null;
  dueAt: Date | null;
  reason?: string;
}

export class FollowUpService {
  private readonly clock: () => Date;
  private readonly scheduledDelayMs: number;
  private readonly previewDelayMs: number;

  constructor(private readonly deps: FollowUpDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.scheduledDelayMs = deps.scheduledDelayMs ?? 24 * 60 * 60 * 1000;
    this.previewDelayMs = deps.previewDelayMs ?? 60 * 60 * 1000;
  }

  async schedule(
    businessId: string,
    input: ScheduleFollowUpInput,
  ): Promise<ScheduleFollowUpResult> {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    const status = business.status as BusinessStatus;

    if (status === 'opted_out' || status === 'suppressed' || status === 'completed' || status === 'closed') {
      return { status: 'blocked', taskId: null, dueAt: null, reason: `terminal:${status}` };
    }

    if (input.reason === 'scheduled' && status !== 'follow_up_later') {
      return { status: 'blocked', taskId: null, dueAt: null, reason: `not_follow_up_later:${status}` };
    }

    if (input.reason === 'preview_nudge' && status !== 'deployed') {
      return { status: 'blocked', taskId: null, dueAt: null, reason: `not_deployed:${status}` };
    }

    if (input.reason === 'preview_nudge' && !input.deploymentId) {
      throw new ValidationError('A preview follow-up requires the deployment it announces');
    }

    const generationVersion = input.generationVersion ?? 1;
    const delayMs =
      input.delayMs ?? (input.reason === 'preview_nudge' ? this.previewDelayMs : this.scheduledDelayMs);
    const dueAt = new Date(this.clock().getTime() + delayMs);

    let conversation =
      input.conversationId !== undefined
        ? this.deps.conversations.getByIdOrThrow(input.conversationId)
        : this.deps.conversations.findLatestForBusiness(businessId);

    if (!conversation) {
      conversation = this.deps.conversations.findOrCreate({
        businessId,
        provider: this.deps.messaging.meta.name,
        providerChatId: business.phone,
        simulated: this.deps.simulated,
        scenario: 'happy',
        now: this.clock(),
      });
    }

    if (input.reason === 'scheduled') {
      this.deps.businesses.update(businessId, { followUpDueAt: dueAt });
    }

    // The nudge body is rendered by the worker from the deployment row, so it
    // cannot drift from the URL that was actually published.
    const payload =
      input.reason === 'preview_nudge'
        ? {
            conversationId: conversation.id,
            reason: input.reason,
            deploymentId: input.deploymentId as string,
          }
        : {
            conversationId: conversation.id,
            reason: input.reason,
            messageBody: renderTemplate(this.deps.template, { businessName: business.name }),
          };

    const key =
      input.reason === 'preview_nudge'
        ? `preview_followup:${businessId}:${generationVersion}`
        : idempotencyKey.followup(businessId, generationVersion);

    const published = this.deps.outbox.publishTask({
      type: 'send_followup',
      businessId,
      idempotencyKey: key,
      payload,
      delayMs,
      maxAttempts: 3,
    });

    this.deps.events.record(businessId, 'followup.scheduled', {
      taskId: published.taskId,
      reason: input.reason,
      dueAt: dueAt.toISOString(),
      conversationId: conversation.id,
      deploymentId: input.deploymentId ?? null,
      simulated: this.deps.simulated,
    });

    await this.deps.outbox.flush();

    return { status: 'scheduled', taskId: published.taskId, dueAt };
  }
}
