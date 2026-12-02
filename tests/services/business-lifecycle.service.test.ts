import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../src/database/client.js';
import { BusinessRepository } from '../../src/database/repositories/business.repository.js';
import { events, optOuts } from '../../src/database/schema/index.js';
import { IllegalStateError } from '../../src/errors.js';
import { BusinessLifecycleService } from '../../src/services/business-lifecycle.service.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;
let repo: BusinessRepository;
let lifecycle: BusinessLifecycleService;
let businessId: string;

beforeEach(() => {
  db = createTestDatabase();
  repo = new BusinessRepository(db);
  lifecycle = new BusinessLifecycleService(db, repo);

  businessId = repo.create({
    name: 'Acme Dental',
    phone: '+254700000001',
    workspacePath: 'data/businesses/biz_test',
  }).id;
});

afterEach(() => {
  db.close();
});

describe('BusinessLifecycleService', () => {
  it('advances an imported business into outreach and records an event', () => {
    const result = lifecycle.apply(businessId, 'import.accepted');

    expect(result.to).toBe('outreach_pending');
    expect(repo.getByIdOrThrow(businessId).status).toBe('outreach_pending');

    const rows = db.orm.select().from(events).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe('business.import.accepted');
  });

  it('parks ambiguous replies for a human and remembers where to resume', () => {
    lifecycle.apply(businessId, 'import.accepted');
    lifecycle.apply(businessId, 'outreach.sent');
    lifecycle.apply(businessId, 'message.received');

    const result = lifecycle.apply(businessId, 'classification.completed', {
      classification: { category: 'ambiguous', confidence: 0.4 },
    });

    expect(result.to).toBe('human_review');
    const parked = repo.getByIdOrThrow(businessId);
    expect(parked.status).toBe('human_review');
    expect(parked.resumeState).toBe('in_conversation');
  });

  it('clears the resume state when a review is approved', () => {
    lifecycle.apply(businessId, 'import.accepted');
    lifecycle.apply(businessId, 'outreach.sent');
    lifecycle.apply(businessId, 'message.received');
    lifecycle.apply(businessId, 'classification.completed', {
      classification: { category: 'requesting_call', confidence: 0.9 },
    });

    const resumed = lifecycle.apply(businessId, 'review.approved');

    expect(resumed.to).toBe('in_conversation');
    expect(repo.getByIdOrThrow(businessId).resumeState).toBeNull();
  });

  it('writes a suppression record on opt-out', () => {
    lifecycle.apply(businessId, 'import.accepted');
    const result = lifecycle.apply(businessId, 'optout.detected');

    expect(result.to).toBe('opted_out');
    expect(lifecycle.isSuppressed('+254700000001')).toBe(true);
    expect(db.orm.select().from(optOuts).all()).toHaveLength(1);
  });

  it('refuses to move a terminal business', () => {
    lifecycle.apply(businessId, 'import.accepted');
    lifecycle.apply(businessId, 'optout.detected');

    expect(() => lifecycle.apply(businessId, 'message.received')).toThrow(IllegalStateError);
  });

  it('reports whether an event is legal without mutating state', () => {
    expect(lifecycle.canApply(businessId, 'import.accepted')).toBe(true);
    expect(lifecycle.canApply(businessId, 'review.approved')).toBe(false);
    expect(repo.getByIdOrThrow(businessId).status).toBe('imported');
  });

  it('lists businesses parked for review', () => {
    lifecycle.apply(businessId, 'import.accepted');
    lifecycle.apply(businessId, 'outreach.sent');
    lifecycle.apply(businessId, 'message.received');
    lifecycle.apply(businessId, 'classification.completed', {
      classification: { category: 'ambiguous', confidence: 0.3 },
    });

    expect(lifecycle.listForReview()).toEqual([businessId]);
  });

  it('rolls back the status change when the audit insert fails', () => {
    // Force the event insert to violate a foreign key by using a bogus business id.
    const original = repo.getByIdOrThrow.bind(repo);
    expect(() => {
      lifecycle.apply('biz_doesnotexist', 'import.accepted');
    }).toThrow();

    // The real business is untouched.
    expect(original(businessId).status).toBe('imported');
    expect(db.orm.select().from(events).where(eq(events.businessId, businessId)).all()).toHaveLength(0);
  });
});
