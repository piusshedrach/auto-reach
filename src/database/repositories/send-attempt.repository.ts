import { and, count, eq } from 'drizzle-orm';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import {
  messageSendAttempts,
  type SendAttemptRow,
} from '../schema/index.js';

export interface CreateSendAttemptInput {
  messageId: string;
  businessId: string;
  provider: string;
  attempt: number;
  status: 'pending' | 'sent' | 'failed' | 'uncertain';
  providerMessageId?: string | null;
  error?: Record<string, unknown> | null;
  simulated: boolean;
  scenario?: string | null;
  now?: Date;
}

export class SendAttemptRepository {
  constructor(private readonly db: DatabaseHandle) {}

  create(input: CreateSendAttemptInput): SendAttemptRow {
    return this.db.orm
      .insert(messageSendAttempts)
      .values({
        id: ids.sendAttempt(),
        messageId: input.messageId,
        businessId: input.businessId,
        provider: input.provider,
        attempt: input.attempt,
        status: input.status,
        providerMessageId: input.providerMessageId ?? null,
        error: input.error ?? null,
        simulated: input.simulated,
        scenario: input.scenario ?? null,
        createdAt: input.now ?? new Date(),
      })
      .returning()
      .get();
  }

  findByMessageAndAttempt(messageId: string, attempt: number): SendAttemptRow | null {
    return (
      this.db.orm
        .select()
        .from(messageSendAttempts)
        .where(
          and(
            eq(messageSendAttempts.messageId, messageId),
            eq(messageSendAttempts.attempt, attempt),
          ),
        )
        .get() ?? null
    );
  }

  countForMessage(messageId: string): number {
    const row = this.db.orm
      .select({ value: count() })
      .from(messageSendAttempts)
      .where(eq(messageSendAttempts.messageId, messageId))
      .get();
    return row?.value ?? 0;
  }

  countSentForMessage(messageId: string): number {
    const row = this.db.orm
      .select({ value: count() })
      .from(messageSendAttempts)
      .where(
        and(
          eq(messageSendAttempts.messageId, messageId),
          eq(messageSendAttempts.status, 'sent'),
        ),
      )
      .get();
    return row?.value ?? 0;
  }

  update(
    id: string,
    patch: Partial<Omit<SendAttemptRow, 'id' | 'createdAt'>>,
  ): SendAttemptRow {
    const updated = this.db.orm
      .update(messageSendAttempts)
      .set(patch)
      .where(eq(messageSendAttempts.id, id))
      .returning()
      .get();
    if (!updated) throw new Error(`Send attempt '${id}' disappeared`);
    return updated;
  }
}
