import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { MessageRepository } from '../database/repositories/message.repository.js';
import type { TaskRepository } from '../database/repositories/task.repository.js';
import type { BusinessStatus, ClassificationCategory } from '../domain/lifecycle.js';
import type {
  ClassificationHistoryEntry,
  ClassificationProvider,
} from '../providers/contracts.js';
import type { BusinessLifecycleService } from './business-lifecycle.service.js';
import type { FollowUpService } from './followup.service.js';
import type { OutboxService } from './outbox.service.js';
import type { PipelineService } from './pipeline.service.js';

export interface ClassificationDeps {
  businesses: BusinessRepository;
  messages: MessageRepository;
  tasks: TaskRepository;
  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  events: EventRepository;
  provider: ClassificationProvider;
  followUps: FollowUpService;
  pipeline: PipelineService;
  simulated: boolean;
  clock?: () => Date;
}

export interface ClassifyInput {
  taskId: string;
  businessId: string;
  conversationId: string;
  messageId: string;
  messageText: string;
}

export interface ClassifyResult {
  status: 'classified' | 'already_classified';
  category: ClassificationCategory;
  confidence: number;
  businessStatus: BusinessStatus;
  simulated: boolean;
}

/**
 * Classification worker body.
 *
 * The provider only proposes a category. The lifecycle table decides what that
 * category *means* for the business, and the effects here enqueue the next
 * stage. Re-running a classified message re-applies the outcome idempotently
 * instead of calling the provider twice.
 */
export class ClassificationService {
  private readonly clock: () => Date;

  constructor(private readonly deps: ClassificationDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  async classify(input: ClassifyInput): Promise<ClassifyResult> {
    const message = this.deps.messages.getByIdOrThrow(input.messageId);

    let category: ClassificationCategory;
    let confidence: number;
    let status: ClassifyResult['status'] = 'classified';

    if (message.classifiedAt && message.classification) {
      category = message.classification.category as ClassificationCategory;
      confidence = Number(message.classification.confidence ?? 0);
      status = 'already_classified';
    } else {
      const result = await this.deps.provider.classify({
        businessId: input.businessId,
        conversationId: input.conversationId,
        messageId: input.messageId,
        messageText: input.messageText,
        business: this.businessContext(input.businessId),
        history: this.conversationHistory(input.conversationId, message.id),
        scenario: message.scenario ?? undefined,
      });

      category = result.category;
      confidence = result.confidence;
      const now = this.clock();

      this.deps.messages.setClassification(
        message.id,
        {
          category,
          confidence,
          provider: result.provider,
          reasoning: result.reasoning,
          simulated: result.simulated,
        },
        now,
      );

      if (category === 'opt_out') {
        this.applyOptOut(input.businessId, result.provider, result.simulated);
      } else {
        this.deps.lifecycle.apply(input.businessId, 'classification.completed', {
          classification: { category, confidence },
        });
        this.deps.events.record(input.businessId, 'classification.completed', {
          messageId: input.messageId,
          taskId: input.taskId,
          category,
          confidence,
          provider: result.provider,
          simulated: result.simulated,
          reasoning: result.reasoning,
        });
      }
    }

    await this.applyOutcome(input.businessId, category, confidence);
    await this.deps.outbox.flush();

    return {
      status,
      category,
      confidence,
      businessStatus: this.deps.businesses.getByIdOrThrow(input.businessId)
        .status as BusinessStatus,
      simulated: this.deps.simulated,
    };
  }

  /** Non-secret context the model needs to read a reply correctly. */
  private businessContext(businessId: string) {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    return {
      name: business.name,
      category: business.category ?? null,
      location: business.location ?? null,
      website: business.website ?? null,
    };
  }

  /**
   * The last few turns, oldest first, excluding the message being classified.
   * Bounded so a long thread cannot grow the prompt without limit.
   */
  private conversationHistory(conversationId: string, currentMessageId: string): ClassificationHistoryEntry[] {
    const rows = this.deps.messages.listForConversation(conversationId, 20);
    return rows
      .filter((row) => row.id !== currentMessageId && row.content !== null)
      .reverse()
      .map((row) => ({
        direction: row.direction === 'inbound' ? 'inbound' : 'outbound',
        content: row.content as string,
      }));
  }

  private applyOptOut(businessId: string, provider: string, simulated: boolean): void {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    if (business.status !== 'opted_out') {
      this.deps.lifecycle.apply(businessId, 'optout.detected');
    }
    this.deps.tasks.cancelPendingForBusiness(businessId, 'opt-out detected in reply');
    this.deps.events.record(businessId, 'classification.opt_out', {
      provider,
      simulated,
    });
  }

  private async applyOutcome(
    businessId: string,
    category: ClassificationCategory,
    _confidence: number,
  ): Promise<void> {
    const business = this.deps.businesses.getByIdOrThrow(businessId);
    const status = business.status as BusinessStatus;

    switch (status) {
      case 'pipeline_pending':
        await this.deps.pipeline.start(businessId);
        return;
      case 'follow_up_later':
        await this.deps.followUps.schedule(businessId, {
          reason: 'scheduled',
          generationVersion: 1,
        });
        return;
      case 'not_interested':
      case 'opted_out':
        this.deps.tasks.cancelPendingForBusiness(businessId, `classification:${category}`);
        return;
      default:
        return;
    }
  }
}
