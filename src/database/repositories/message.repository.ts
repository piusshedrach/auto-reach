import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ClassificationCategory } from '../../domain/lifecycle.js';
import { NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { messages, type MessageRow, type NewMessageRow } from '../schema/index.js';

export interface CreateMessageInput {
  id?: string;
  businessId: string | null;
  conversationId: string | null;
  providerMessageId?: string | null;
  direction: 'inbound' | 'outbound';
  messageType: string;
  taskId?: string | null;
  outboundKind?: string | null;
  content: string | null;
  deliveryStatus?: string;
  simulated: boolean;
  scenario?: string | null;
  receivedAt?: Date | null;
  sentAt?: Date | null;
}

export interface ClassificationRecord {
  category: ClassificationCategory;
  confidence: number;
  provider: string;
  reasoning: string;
  simulated: boolean;
}

export class MessageRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateMessageInput): MessageRow {
    const row: NewMessageRow = {
      id: input.id ?? ids.message(),
      businessId: input.businessId,
      conversationId: input.conversationId,
      providerMessageId: input.providerMessageId ?? null,
      direction: input.direction,
      messageType: input.messageType,
      taskId: input.taskId ?? null,
      outboundKind: input.outboundKind ?? null,
      content: input.content,
      deliveryStatus: input.deliveryStatus ?? 'pending',
      simulated: input.simulated,
      scenario: input.scenario ?? null,
      receivedAt: input.receivedAt ?? null,
      sentAt: input.sentAt ?? null,
      createdAt: new Date(),
    };

    return this.db.orm.insert(messages).values(row).returning().get();
  }

  findById(id: string): MessageRow | null {
    return this.db.orm.select().from(messages).where(eq(messages.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): MessageRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Message', id);
    return row;
  }

  findByProviderMessageId(providerMessageId: string): MessageRow | null {
    return (
      this.db.orm
        .select()
        .from(messages)
        .where(eq(messages.providerMessageId, providerMessageId))
        .get() ?? null
    );
  }

  findByTaskId(taskId: string): MessageRow | null {
    return (
      this.db.orm
        .select()
        .from(messages)
        .where(eq(messages.taskId, taskId))
        .get() ?? null
    );
  }

  listForConversation(conversationId: string, limit = 100): MessageRow[] {
    return this.db.orm
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(limit)
      .all();
  }

  listUnmatched(limit = 100): MessageRow[] {
    return this.db.orm
      .select()
      .from(messages)
      .where(and(isNull(messages.businessId), eq(messages.direction, 'inbound')))
      .orderBy(desc(messages.createdAt))
      .limit(limit)
      .all();
  }

  markSent(id: string, providerMessageId: string | null, sentAt: Date): void {
    this.db.orm
      .update(messages)
      .set({ deliveryStatus: 'sent', providerMessageId, sentAt })
      .where(eq(messages.id, id))
      .run();
  }

  markDelivery(id: string, status: 'failed' | 'uncertain' | 'delivered'): void {
    this.db.orm.update(messages).set({ deliveryStatus: status }).where(eq(messages.id, id)).run();
  }

  setClassification(id: string, record: ClassificationRecord, at: Date): void {
    this.db.orm
      .update(messages)
      .set({
        classification: {
          category: record.category,
          confidence: record.confidence,
          provider: record.provider,
          reasoning: record.reasoning,
          simulated: record.simulated,
        },
        classificationConfidence: record.confidence,
        classifiedAt: at,
      })
      .where(eq(messages.id, id))
      .run();
  }
}
