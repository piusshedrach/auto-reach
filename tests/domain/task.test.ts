import { describe, expect, it } from 'vitest';
import { idempotencyKey, isClaimable, Task, type TaskStatus } from '../../src/domain/task.js';

const ISO = '2026-01-01T00:00:00.000Z';

const base = {
  id: 'tsk_' + 'a'.repeat(24),
  businessId: 'biz_' + 'b'.repeat(12),
  pipelineRunId: null,
  status: 'pending' as TaskStatus,
  attempts: 0,
  maxAttempts: 3,
  idempotencyKey: 'outreach:biz_b:campaign-1',
  dependsOn: [],
  priority: 50,
  availableAt: ISO,
  lease: null,
  createdAt: ISO,
  updatedAt: ISO,
  error: null,
};

const outreachTask = {
  ...base,
  type: 'send_outreach' as const,
  payload: {
    conversationId: 'cnv_' + 'c'.repeat(12),
    messageBody: 'Hello, we build websites for local businesses.',
  },
};

describe('Task schema', () => {
  it('accepts a well-formed outreach task', () => {
    const parsed = Task.safeParse(outreachTask);
    expect(parsed.success).toBe(true);
  });

  it('rejects an unknown task type', () => {
    const parsed = Task.safeParse({ ...outreachTask, type: 'send_email' });
    expect(parsed.success).toBe(false);
  });

  it('rejects a missing payload field', () => {
    const parsed = Task.safeParse({
      ...outreachTask,
      payload: { conversationId: 'cnv_' + 'c'.repeat(12) },
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects a malformed business id', () => {
    const parsed = Task.safeParse({ ...outreachTask, businessId: 'business-1' });
    expect(parsed.success).toBe(false);
  });

  it('rejects an impossible attempt count', () => {
    const parsed = Task.safeParse({ ...outreachTask, attempts: -1 });
    expect(parsed.success).toBe(false);
  });

  it('requires a repair attempt on development tasks', () => {
    const parsed = Task.safeParse({
      ...base,
      type: 'develop_website',
      payload: {
        generationVersion: 1,
        workspaceDir: 'C:/data/businesses/biz_x',
        templateId: 'local-services',
        designArtifact: 'design/design-spec.json',
      },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('idempotency keys', () => {
  it('are deterministic for the same logical work', () => {
    expect(idempotencyKey.outreach('biz_1', 'c1')).toBe(idempotencyKey.outreach('biz_1', 'c1'));
  });

  it('differ across generations', () => {
    expect(idempotencyKey.research('biz_1', 1)).not.toBe(idempotencyKey.research('biz_1', 2));
  });

  it('encode the unit of work, not the attempt', () => {
    expect(idempotencyKey.classification('msg_abc')).toBe('classification:msg_abc');
    expect(idempotencyKey.deployment('biz_1', 3)).toBe('deployment:biz_1:3');
  });
});

describe('isClaimable', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  const task = (over: Partial<{ status: TaskStatus; availableAt: string; dependsOn: string[] }> = {}) => ({
    status: 'pending' as TaskStatus,
    availableAt: ISO,
    dependsOn: [] as string[],
    ...over,
  });

  it('claims a pending task whose timer has passed', () => {
    expect(isClaimable(task(), new Set(), now)).toBe(true);
  });

  it('refuses a task scheduled in the future', () => {
    expect(isClaimable(task({ availableAt: '2026-06-01T00:00:00Z' }), new Set(), now)).toBe(false);
  });

  it('refuses a task whose dependencies have not succeeded', () => {
    expect(isClaimable(task({ dependsOn: ['tsk_dep'] }), new Set(), now)).toBe(false);
    expect(isClaimable(task({ dependsOn: ['tsk_dep'] }), new Set(['tsk_dep']), now)).toBe(true);
  });

  it('refuses a task that is already terminal', () => {
    expect(isClaimable(task({ status: 'succeeded' }), new Set(), now)).toBe(false);
    expect(isClaimable(task({ status: 'claimed' }), new Set(), now)).toBe(false);
  });
});
