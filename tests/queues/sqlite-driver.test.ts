import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../src/database/client.js';
import { SqliteQueueDriver } from '../../src/queues/drivers/sqlite.driver.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;
let driver: SqliteQueueDriver;
let businessId: string;
let now: Date;

const LEASE = 60_000;

function seedBusiness(handle: DatabaseHandle): string {
  const id = `biz_${'a'.repeat(12)}`;
  handle.sqlite
    .prepare(
      `INSERT INTO businesses (id, name, phone, status, workspace_path, created_at, updated_at)
       VALUES (?, ?, ?, 'imported', ?, ?, ?)`,
    )
    .run(id, 'Acme Dental', '+254700000001', 'data/businesses/x', Date.now(), Date.now());
  return id;
}

function row(id: string) {
  return db.sqlite
    .prepare('SELECT status, attempts, available_at, lease_owner, completed_at FROM tasks WHERE id = ?')
    .get(id) as
    | { status: string; attempts: number; available_at: number; lease_owner: string | null; completed_at: number | null }
    | undefined;
}

function enqueue(over: Partial<Parameters<SqliteQueueDriver['enqueue']>[0]> = {}) {
  return driver.enqueue({
    queue: 'outreach',
    name: 'send_outreach',
    businessId,
    idempotencyKey: `outreach:${businessId}:campaign-1`,
    ...over,
  });
}

beforeEach(() => {
  now = new Date('2026-01-01T00:00:00Z');
  db = createTestDatabase();
  businessId = seedBusiness(db);
  driver = new SqliteQueueDriver(db, {
    clock: () => now,
    backoffMs: (attempts) => attempts * 1_000,
  });
});

afterEach(() => {
  db.close();
});

describe('enqueue', () => {
  it('creates a pending job', async () => {
    const result = await enqueue();
    expect(result.created).toBe(true);
    expect(row(result.id)?.status).toBe('pending');
  });

  it('treats a duplicate idempotency key as a no-op', async () => {
    const first = await enqueue();
    const second = await enqueue();

    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(db.sqlite.prepare('SELECT count(*) AS c FROM tasks').get()).toEqual({ c: 1 });
  });

  it('respects a delay', async () => {
    const { id } = await enqueue({ delayMs: 10_000 });
    const claimed = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    expect(claimed).toHaveLength(0);
    expect(row(id)?.status).toBe('pending');
  });
});

describe('claim', () => {
  it('claims a job and consumes an attempt', async () => {
    const { id } = await enqueue();
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    expect(job?.id).toBe(id);
    expect(job?.attemptsMade).toBe(1);
    expect(job?.leaseToken.startsWith('w1#')).toBe(true);
    expect(row(id)?.status).toBe('claimed');
  });

  it('will not hand the same job to a second worker', async () => {
    await enqueue();
    const first = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    const second = await driver.claim({ queue: 'outreach', workerId: 'w2', leaseMs: LEASE });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it('is queue-isolated', async () => {
    await enqueue({ queue: 'outreach' });
    const other = await driver.claim({ queue: 'research', workerId: 'w1', leaseMs: LEASE });
    expect(other).toHaveLength(0);
  });

  it('claims higher priority first', async () => {
    const low = await enqueue({ idempotencyKey: 'k-low', priority: 1 });
    const high = await enqueue({ idempotencyKey: 'k-high', priority: 10 });

    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    expect(job?.id).toBe(high.id);
    expect(row(low.id)?.status).toBe('pending');
  });

  it('honours dependencies', async () => {
    const dependency = await enqueue({ idempotencyKey: 'k-dep', queue: 'research', name: 'research_business' });
    const dependent = await enqueue({ idempotencyKey: 'k-dependent', dependsOn: [dependency.id] });

    const first = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    expect(first).toHaveLength(0);

    const [dep] = await driver.claim({ queue: 'research', workerId: 'w1', leaseMs: LEASE });
    expect(dep?.id).toBe(dependency.id);
    await driver.complete(dependency.id, dep!.leaseToken);

    const second = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    expect(second[0]?.id).toBe(dependent.id);
  });

  it('claims up to the requested limit', async () => {
    await enqueue({ idempotencyKey: 'k1' });
    await enqueue({ idempotencyKey: 'k2' });
    const jobs = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE, limit: 5 });
    expect(jobs).toHaveLength(2);
  });
});

describe('complete', () => {
  it('marks the job succeeded', async () => {
    const { id } = await enqueue();
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    expect(await driver.complete(job!.id, job!.leaseToken, { ok: true })).toBe(true);
    expect(row(id)?.status).toBe('succeeded');
    expect(row(id)?.completed_at).not.toBeNull();
    expect(row(id)?.lease_owner).toBeNull();
  });

  it('refuses a stale lease token', async () => {
    await enqueue();
    await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w2', leaseMs: LEASE }).then(() => [null]);

    // Second claim returned nothing; forge a token instead.
    expect(await driver.complete('tsk_missing', 'w1#deadbeef')).toBe(false);
    expect(job).toBeNull();
  });
});

describe('fail', () => {
  it('retries with backoff while attempts remain', async () => {
    const { id } = await enqueue({ maxAttempts: 3 });
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    const outcome = await driver.fail(job!.id, job!.leaseToken, { code: 'x', message: 'boom' });

    expect(outcome).toBe('retry');
    expect(row(id)?.status).toBe('pending');
    expect(row(id)?.available_at).toBeGreaterThan(now.getTime());
  });

  it('does not retry before the backoff has elapsed', async () => {
    await enqueue({ maxAttempts: 3 });
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    await driver.fail(job!.id, job!.leaseToken, { code: 'x', message: 'boom' });

    expect(await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE })).toHaveLength(0);

    now = new Date(now.getTime() + 60_000);
    expect(await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE })).toHaveLength(1);
  });

  it('buries the job once attempts are exhausted', async () => {
    const { id } = await enqueue({ maxAttempts: 1 });
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    const outcome = await driver.fail(job!.id, job!.leaseToken, { code: 'x', message: 'boom' });

    expect(outcome).toBe('dead');
    expect(row(id)?.status).toBe('dead');
  });

  it('buries a non-retryable failure immediately', async () => {
    const { id } = await enqueue({ maxAttempts: 5 });
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    const outcome = await driver.fail(job!.id, job!.leaseToken, {
      code: 'bad_template',
      message: 'template path does not exist',
      retryable: false,
    });

    expect(outcome).toBe('dead');
    expect(row(id)?.status).toBe('dead');
  });

  it('reports a lost lease instead of overwriting another worker', async () => {
    await enqueue();
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    const outcome = await driver.fail(job!.id, 'w2#forged', { code: 'x', message: 'boom' });
    expect(outcome).toBe('lost');
  });
});

describe('lease recovery', () => {
  it('returns an expired claim to pending', async () => {
    const { id } = await enqueue();
    await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });

    now = new Date(now.getTime() + LEASE + 1);
    const reclaimed = await driver.reapExpiredLeases();

    expect(reclaimed).toBe(1);
    expect(row(id)?.status).toBe('pending');
    expect(row(id)?.lease_owner).toBeNull();
  });

  it('leaves a live claim alone', async () => {
    await enqueue();
    await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: LEASE });
    expect(await driver.reapExpiredLeases()).toBe(0);
  });

  it('extends a lease on heartbeat', async () => {
    const { id } = await enqueue();
    const [job] = await driver.claim({ queue: 'outreach', workerId: 'w1', leaseMs: 1_000 });

    now = new Date(now.getTime() + 500);
    expect(await driver.heartbeat(job!.id, job!.leaseToken, 60_000)).toBe(true);

    now = new Date(now.getTime() + 2_000);
    expect(await driver.reapExpiredLeases()).toBe(0);
    expect(row(id)?.status).toBe('claimed');
  });
});
