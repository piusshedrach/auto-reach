import { and, desc, eq } from 'drizzle-orm';
import { ConflictError, NotFoundError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { DatabaseHandle } from '../client.js';
import { conversations, type ConversationRow } from '../schema/index.js';

export interface FindOrCreateConversationInput {
  businessId: string;
  provider: string;
  /** For WhatsApp this is the E.164 phone number. */
  providerChatId: string;
  simulated: boolean;
  scenario?: string | null;
  now?: Date;
}

export class ConversationRepository {
  constructor(private readonly db: DatabaseHandle) {}

  findById(id: string): ConversationRow | null {
    return this.db.orm.select().from(conversations).where(eq(conversations.id, id)).get() ?? null;
  }

  getByIdOrThrow(id: string): ConversationRow {
    const row = this.findById(id);
    if (!row) throw new NotFoundError('Conversation', id);
    return row;
  }

  findByProviderChat(provider: string, providerChatId: string): ConversationRow | null {
    return (
      this.db.orm
        .select()
        .from(conversations)
        .where(
          and(eq(conversations.provider, provider), eq(conversations.providerChatId, providerChatId)),
        )
        .get() ?? null
    );
  }

  findLatestForBusiness(businessId: string): ConversationRow | null {
    return (
      this.db.orm
        .select()
        .from(conversations)
        .where(eq(conversations.businessId, businessId))
        .orderBy(desc(conversations.createdAt))
        .get() ?? null
    );
  }

  listForBusiness(businessId: string): ConversationRow[] {
    return this.db.orm
      .select()
      .from(conversations)
      .where(eq(conversations.businessId, businessId))
      .orderBy(desc(conversations.createdAt))
      .all();
  }

  /**
   * A provider chat id is unique per provider. If it is already attached to a
   * different business, that is a real ambiguity (two imported businesses
   * sharing a phone number) and must be surfaced, not silently merged.
   */
  findOrCreate(input: FindOrCreateConversationInput): ConversationRow {
    const existing = this.findByProviderChat(input.provider, input.providerChatId);
    if (existing) {
      if (existing.businessId !== input.businessId) {
        throw new ConflictError(
          `Phone ${input.providerChatId} is already attached to business ${existing.businessId}`,
          { conversationId: existing.id, provider: input.provider },
        );
      }
      return existing;
    }

    const now = input.now ?? new Date();
    return this.db.orm
      .insert(conversations)
      .values({
        id: ids.conversation(),
        businessId: input.businessId,
        provider: input.provider,
        providerChatId: input.providerChatId,
        simulated: input.simulated,
        scenario: input.scenario ?? null,
        createdAt: now,
        lastMessageAt: now,
      })
      .returning()
      .get();
  }

  touch(id: string, at: Date): void {
    this.db.orm
      .update(conversations)
      .set({ lastMessageAt: at })
      .where(eq(conversations.id, id))
      .run();
  }

  setScenario(id: string, scenario: string): void {
    this.db.orm
      .update(conversations)
      .set({ scenario })
      .where(eq(conversations.id, id))
      .run();
  }
}
