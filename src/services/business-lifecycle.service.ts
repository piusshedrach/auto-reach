import { and, count, eq } from 'drizzle-orm';
import {
  applyBusinessEvent,
  BUSINESS_STATUSES,
  IllegalTransitionError,
  type BusinessEvent,
  type BusinessStatus,
  type ClassificationCategory,
  type PipelineRunStatus,
  type TransitionContext,
  type TransitionResult,
} from '../domain/lifecycle.js';
import type { DatabaseHandle } from '../database/client.js';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import {
  businesses,
  events,
  messageSendAttempts,
  optOuts,
} from '../database/schema/index.js';
import { IllegalStateError } from '../errors.js';
import { ids } from '../utils/id.js';

export interface TransitionInput {
  classification?: { category: ClassificationCategory; confidence: number } | null;
  pipelineRun?: { status: PipelineRunStatus } | null;
  followUpDueAt?: Date | null;
  now?: Date;
}

/**
 * The single place business status may change (plan §5.4).
 *
 * Workers and agents call `apply()` with an event. They never write
 * `businesses.status` themselves — that is what stops an agent from marking
 * itself successful.
 */
export class BusinessLifecycleService {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly repo: BusinessRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  isSuppressed(phone: string): boolean {
    const row = this.db.orm
      .select({ id: optOuts.id })
      .from(optOuts)
      .where(eq(optOuts.phone, phone))
      .get();
    return row !== undefined;
  }

  private outreachAttempts(businessId: string): number {
    const row = this.db.orm
      .select({ value: count() })
      .from(messageSendAttempts)
      .where(eq(messageSendAttempts.businessId, businessId))
      .get();
    return row?.value ?? 0;
  }

  private static asStatus(value: string): BusinessStatus {
    if ((BUSINESS_STATUSES as readonly string[]).includes(value)) {
      return value as BusinessStatus;
    }
    throw new IllegalStateError(`Unknown persisted business status '${value}'`, {
      status: value,
    });
  }

  /**
   * Validate a transition, then persist the status change, the resume state, the
   * audit event, and (on opt-out) the suppression record in one transaction.
   */
  apply(businessId: string, event: BusinessEvent, input: TransitionInput = {}): TransitionResult {
    const business = this.repo.getByIdOrThrow(businessId);
    const now = input.now ?? this.clock();

    const ctx: TransitionContext = {
      business: {
        status: BusinessLifecycleService.asStatus(business.status),
        outreachAttempts: this.outreachAttempts(businessId),
        resumeState: business.resumeState
          ? BusinessLifecycleService.asStatus(business.resumeState)
          : null,
      },
      suppressed: this.isSuppressed(business.phone),
      classification: input.classification ?? null,
      pipelineRun: input.pipelineRun ?? null,
      followUpDueAt: input.followUpDueAt ?? business.followUpDueAt ?? null,
      now,
    };

    let result: TransitionResult;
    try {
      result = applyBusinessEvent(event, ctx);
    } catch (err) {
      if (err instanceof IllegalTransitionError) {
        throw new IllegalStateError(err.message, {
          businessId,
          from: err.from,
          event: err.event,
          reason: err.reason,
        });
      }
      throw err;
    }

    const parksForReview = result.effects.includes('park_for_review');
    const resumeState: BusinessStatus | null = parksForReview
      ? result.from
      : result.from === 'human_review'
        ? null
        : ctx.business.resumeState;

    this.db.orm.transaction((tx) => {
      tx.update(businesses)
        .set({ status: result.to, resumeState, updatedAt: now })
        .where(eq(businesses.id, businessId))
        .run();

      tx.insert(events)
        .values({
          id: ids.event(),
          businessId,
          type: `business.${event}`,
          payload: {
            from: result.from,
            to: result.to,
            guard: result.guardName,
            effects: [...result.effects],
          },
          createdAt: now,
        })
        .run();

      if (result.effects.includes('write_suppression')) {
        tx.insert(optOuts)
          .values({
            id: ids.optOut(),
            phone: business.phone,
            reason: 'detected_in_conversation',
            source: 'lifecycle',
            createdAt: now,
          })
          .onConflictDoNothing()
          .run();
      }
    });

    return result;
  }

  /** Convenience for callers that only need to know whether an event is legal. */
  canApply(businessId: string, event: BusinessEvent): boolean {
    try {
      const business = this.repo.getByIdOrThrow(businessId);
      applyBusinessEvent(event, {
        business: {
          status: BusinessLifecycleService.asStatus(business.status),
          outreachAttempts: this.outreachAttempts(businessId),
          resumeState: business.resumeState
            ? BusinessLifecycleService.asStatus(business.resumeState)
            : null,
        },
        suppressed: this.isSuppressed(business.phone),
        classification: null,
        pipelineRun: null,
        followUpDueAt: business.followUpDueAt ?? null,
        now: this.clock(),
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Business ids currently parked in `human_review`, for the review UI/API. */
  listForReview(): string[] {
    return this.db.orm
      .select({ id: businesses.id })
      .from(businesses)
      .where(and(eq(businesses.status, 'human_review')))
      .all()
      .map((r) => r.id);
  }
}
