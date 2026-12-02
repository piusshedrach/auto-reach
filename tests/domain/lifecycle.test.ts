import { describe, expect, it } from 'vitest';
import {
  applyBusinessEvent,
  IllegalTransitionError,
  validateMachines,
  type BusinessEvent,
  type BusinessStatus,
  type TransitionContext,
} from '../../src/domain/lifecycle.js';

function ctx(overrides: Partial<TransitionContext> = {}): TransitionContext {
  return {
    business: { status: 'in_conversation', outreachAttempts: 0, resumeState: null },
    suppressed: false,
    classification: null,
    pipelineRun: null,
    followUpDueAt: null,
    now: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function status(s: BusinessStatus): TransitionContext['business'] {
  return { status: s, outreachAttempts: 0, resumeState: null };
}

describe('transition table integrity', () => {
  it('has no unknown states, no dead ends, and no exits from terminal states', () => {
    expect(validateMachines()).toEqual([]);
  });
});

describe('classification fan-out', () => {
  const cases: Array<[string, TransitionContext, BusinessStatus]> = [
    ['confident interested', ctx({ classification: { category: 'interested', confidence: 0.9 } }), 'pipeline_pending'],
    ['low-confidence interested goes to a human', ctx({ classification: { category: 'interested', confidence: 0.4 } }), 'human_review'],
    ['not interested', ctx({ classification: { category: 'not_interested', confidence: 0.95 } }), 'not_interested'],
    ['requesting a call', ctx({ classification: { category: 'requesting_call', confidence: 0.9 } }), 'human_review'],
    ['requesting information', ctx({ classification: { category: 'requesting_information', confidence: 0.9 } }), 'human_review'],
    ['ambiguous', ctx({ classification: { category: 'ambiguous', confidence: 0.9 } }), 'human_review'],
    ['follow up later', ctx({ classification: { category: 'follow_up_later', confidence: 0.9 } }), 'follow_up_later'],
    ['automated reply', ctx({ classification: { category: 'automated_reply', confidence: 0.9 } }), 'awaiting_response'],
    ['other', ctx({ classification: { category: 'other', confidence: 0.9 } }), 'awaiting_response'],
  ];

  it.each(cases)('%s', (_name, context, expected) => {
    const result = applyBusinessEvent('classification.completed', context);
    expect(result.to).toBe(expected);
  });
});

describe('global opt-out', () => {
  it('wins from a mid-pipeline state and writes a suppression effect', () => {
    const result = applyBusinessEvent('optout.detected', ctx({ business: status('in_pipeline') }));
    expect(result.to).toBe('opted_out');
    expect(result.effects).toContain('write_suppression');
    expect(result.effects).toContain('cancel_pending_tasks');
  });

  it('is a no-op guard from a terminal state (rejected, not re-applied)', () => {
    expect(() =>
      applyBusinessEvent('optout.detected', ctx({ business: status('completed') })),
    ).toThrow(IllegalTransitionError);
  });
});

describe('terminal states', () => {
  const terminals: BusinessStatus[] = [
    'suppressed',
    'not_interested',
    'opted_out',
    'completed',
    'closed',
  ];

  it.each(terminals)('%s rejects every event', (terminal) => {
    const events: BusinessEvent[] = ['message.received', 'outreach.sent', 'review.approved'];
    for (const event of events) {
      expect(() => applyBusinessEvent(event, ctx({ business: status(terminal) }))).toThrow(
        IllegalTransitionError,
      );
    }
  });
});

describe('human review', () => {
  it('cannot be approved without a resume state', () => {
    expect(() =>
      applyBusinessEvent('review.approved', ctx({ business: status('human_review') })),
    ).toThrow(IllegalTransitionError);
  });

  it('resumes to the recorded state', () => {
    const result = applyBusinessEvent(
      'review.approved',
      ctx({
        business: { status: 'human_review', outreachAttempts: 0, resumeState: 'pipeline_pending' },
      }),
    );
    expect(result.to).toBe('pipeline_pending');
  });

  it('rejection closes the business', () => {
    const result = applyBusinessEvent('review.rejected', ctx({ business: status('human_review') }));
    expect(result.to).toBe('closed');
  });
});

describe('outreach retry bounds', () => {
  it('retries while attempts remain', () => {
    const result = applyBusinessEvent(
      'outreach.retry',
      ctx({ business: { status: 'outreach_failed', outreachAttempts: 1, resumeState: null } }),
    );
    expect(result.to).toBe('outreach_pending');
  });

  it('parks for a human once attempts are exhausted', () => {
    const result = applyBusinessEvent(
      'outreach.exhausted',
      ctx({ business: { status: 'outreach_failed', outreachAttempts: 3, resumeState: null } }),
    );
    expect(result.to).toBe('human_review');
  });

  it('refuses to send when suppressed', () => {
    expect(() =>
      applyBusinessEvent(
        'outreach.retry',
        ctx({
          business: { status: 'outreach_failed', outreachAttempts: 1, resumeState: null },
          suppressed: true,
        }),
      ),
    ).toThrow(IllegalTransitionError);
  });
});

describe('follow-up timing', () => {
  it('only fires when due', () => {
    const notDue = ctx({
      business: status('follow_up_later'),
      followUpDueAt: new Date('2026-02-01T00:00:00Z'),
    });
    expect(() => applyBusinessEvent('followup.due', notDue)).toThrow(IllegalTransitionError);

    const due = ctx({
      business: status('follow_up_later'),
      followUpDueAt: new Date('2025-12-01T00:00:00Z'),
    });
    expect(applyBusinessEvent('followup.due', due).to).toBe('outreach_pending');
  });
});
