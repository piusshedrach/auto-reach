import { renderTemplate, type MessageTemplate } from '../config/outreach.js';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { ConversationRepository } from '../database/repositories/conversation.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { TaskRepository } from '../database/repositories/task.repository.js';
import type { BusinessStatus } from '../domain/lifecycle.js';
import { idempotencyKey } from '../domain/task.js';
import { ConflictError, IllegalStateError } from '../errors.js';
import type { MessagingProvider } from '../providers/contracts.js';
import type { BusinessLifecycleService } from './business-lifecycle.service.js';
import type { OutboxService } from './outbox.service.js';

export interface OutreachDeps {
  businesses: BusinessRepository;
  conversations: ConversationRepository;
  tasks: TaskRepository;
  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  events: EventRepository;
  messaging: MessagingProvider;
  template: MessageTemplate;
  simulated: boolean;
  clock?: () => Date;
}

export interface AcceptOutreachInput {
  scenario?: string;
}

export interface AcceptOutreachResult {
  businessId: string;
  conversationId: string;
  taskId: string;
  status: 'queued' | 'already_queued' | 'suppressed';
  scenario: string;
}

const DEFAULT_SCENARIO = 'happy';

/**
 * Acceptance is the explicit step that makes an imported business eligible for
 * outreach. It is idempotent: repeating it returns the same deterministic task
 * instead of queuing a second message.
 */
export class OutreachService {
  private readonly clock: () => Date;

  constructor(private readonly deps: OutreachDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  async accept(businessId: string, input: AcceptOutreachInput = {}): Promise<AcceptOutreachResult> {
    const key = idempotencyKey.outreach(businessId, 'default');
    const existingTask = this.deps.tasks.findByIdempotencyKey(key);

    const business = this.deps.businesses.getByIdOrThrow(businessId);
    let status = business.status as BusinessStatus;

    if (status === 'imported') {
      const transition = this.deps.lifecycle.apply(businessId, 'import.accepted');
      status = transition.to;
    } else if (status === 'outreach_failed') {
      const transition = this.deps.lifecycle.apply(businessId, 'outreach.retry');
      status = transition.to;
    }

    if (status === 'suppressed' || status === 'opted_out') {
      return {
        businessId,
        conversationId: '',
        taskId: existingTask?.id ?? '',
        status: 'suppressed',
        scenario: input.scenario ?? DEFAULT_SCENARIO,
      };
    }

    if (status !== 'outreach_pending') {
      if (existingTask) {
        const conversation = this.deps.conversations.findLatestForBusiness(businessId);
        return {
          businessId,
          conversationId: conversation?.id ?? '',
          taskId: existingTask.id,
          status: 'already_queued',
          scenario: conversation?.scenario ?? input.scenario ?? DEFAULT_SCENARIO,
        };
      }
      throw new ConflictError(
        `Business '${businessId}' cannot start outreach from '${status}'`,
        { status },
      );
    }

    const now = this.clock();
    const conversation = this.deps.conversations.findOrCreate({
      businessId,
      provider: this.deps.messaging.meta.name,
      providerChatId: business.phone,
      simulated: this.deps.simulated,
      scenario: input.scenario ?? DEFAULT_SCENARIO,
      now,
    });

    const scenario = input.scenario ?? conversation.scenario ?? DEFAULT_SCENARIO;
    if (conversation.scenario === null) {
      this.deps.conversations.setScenario(conversation.id, scenario);
    }

    const messageBody = renderTemplate(this.deps.template, {
      businessName: business.name,
      category: business.category ?? 'business',
      city: business.location ?? '',
    });

    const published = this.deps.outbox.publishTask({
      type: 'send_outreach',
      businessId,
      idempotencyKey: key,
      payload: { conversationId: conversation.id, messageBody },
      maxAttempts: 3,
    });

    this.deps.events.record(businessId, 'outreach.queued', {
      conversationId: conversation.id,
      taskId: published.taskId,
      templateId: this.deps.template.id,
      scenario,
      simulated: this.deps.simulated,
    });

    // Best-effort immediate dispatch. A failure leaves the row pending for the
    // background dispatcher and loses nothing.
    await this.deps.outbox.flush();

    return {
      businessId,
      conversationId: conversation.id,
      taskId: published.taskId,
      status: 'queued',
      scenario,
    };
  }

  /** Explicit opt-out endpoint. Idempotent and effective from any live state. */
  optOut(businessId: string, reason = 'requested_by_operator'): {
    status: BusinessStatus;
    suppressed: boolean;
  } {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    const current = business.status as BusinessStatus;

    if (current === 'opted_out' || current === 'suppressed') {
      return { status: current, suppressed: true };
    }

    try {
      const result = this.deps.lifecycle.apply(businessId, 'optout.detected');
      this.deps.tasks.cancelPendingForBusiness(businessId, 'recipient opted out');
      this.deps.events.record(businessId, 'optout.recorded', { reason });
      return { status: result.to, suppressed: true };
    } catch (err) {
      throw new IllegalStateError(
        err instanceof Error ? err.message : 'Opt-out could not be applied',
        { businessId },
      );
    }
  }
}
