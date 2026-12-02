import { describe, expect, it } from 'vitest';
import {
  assessFailure,
  canRetryAutomatically,
  categorizeFailure,
} from '../../src/domain/failure.js';
import {
  currentProcessIdentity,
  supervisorLiveness,
} from '../../src/services/agent-execution.service.js';

describe('failure taxonomy', () => {
  it('maps stage codes to the plan categories', () => {
    expect(categorizeFailure('timeout')).toBe('agent_timeout');
    expect(categorizeFailure('completion_missing')).toBe('missing_completion_callback');
    expect(categorizeFailure('invalid_artifact')).toBe('invalid_artifact');
    expect(categorizeFailure('deployment_failed')).toBe('deployment_failure');
    expect(categorizeFailure('send_failed')).toBe('whatsapp_send_failure');
    expect(categorizeFailure('unknown_sender')).toBe('unknown_sender');
  });

  it('treats an unknown code as a visible agent failure, not as success', () => {
    expect(assessFailure('something_new')).toMatchObject({
      category: 'agent_process_failed',
      retryable: true,
    });
  });

  it('never auto-retries an external side effect or a review-routed failure', () => {
    expect(canRetryAutomatically('whatsapp_send_failed')).toBe(false);
    expect(canRetryAutomatically('deployment_failure')).toBe(false);
    expect(canRetryAutomatically('invalid_research_data')).toBe(false);
    expect(assessFailure('whatsapp_send_failed').requiresReview).toBe(true);

    expect(canRetryAutomatically('provider_unavailable')).toBe(true);
    expect(canRetryAutomatically('agent_timeout')).toBe(true);
  });
});

describe('supervisor liveness', () => {
  const self = currentProcessIdentity();

  it('cannot decide without process metadata', () => {
    expect(supervisorLiveness(null, self)).toBe('unknown');
    expect(supervisorLiveness({ host: self.host }, self)).toBe('unknown');
  });

  it('leaves an execution on another host to the timeout', () => {
    expect(
      supervisorLiveness({ host: 'elsewhere', pid: 1, startedAt: '2020-01-01' }, self),
    ).toBe('unknown');
  });

  it('treats a matching PID and start time as alive', () => {
    expect(supervisorLiveness(self, self)).toBe('alive');
  });

  it('treats a reused PID from a different start time as dead', () => {
    expect(
      supervisorLiveness({ ...self, startedAt: '2020-01-01T00:00:00.000Z' }, self),
    ).toBe('dead');
  });
});
