import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../src/database/client.js';
import { SqliteQueueDriver } from '../../src/queues/drivers/sqlite.driver.js';
import { startWorker, type WorkerRuntime } from '../../workers/_shared.js';
import { createTestDatabase } from '../helpers/test-db.js';

const LEASE = 60_000;

function seedBusiness(db: DatabaseHandle): string {
  const id = `biz_${'b'.repeat(12)}`;
  db.sqlite
    .prepare(
      `INSERT INTO businesses (id, name, phone, status, workspace_path, created_at, updated_at)
       VALUES (?, ?, ?, 'imported', ?, ?, ?)`,
    )
    .run(id, 'Acme Dental', '+254700000002', 'data/businesses/y', Date.now(), Date.now());
  return id;
}

function taskRow(db: DatabaseHandle, id: string) {
  return db.sqlite
    .prepare('SELECT status, attempts, output FROM tasks WHERE id = ?')
    .get(id) as { status: string; attempts: number; output: string | null } | undefined;
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('worker loop', () => {
  let db: DatabaseHandle;
  let runtime: WorkerRuntime | undefined;

  afterEach(async () => {
    await runtime?.stop();
    runtime = undefined;
    db.close();
  });

  it('claims, processes, and completes a job end to end', async () => {
    db = createTestDatabase();
    const businessId = seedBusiness(db);
    const driver = new SqliteQueueDriver(db, { clock: () => new Date() });

    const seen: string[] = [];
    runtime = startWorker(
      'outreach',
      async (job) => {
        seen.push(job.id);
        return { sent: true };
      },
      { db, driver, pollIntervalMs: 10, leaseMs: LEASE, handleSignals: false },
    );

    const { id } = await driver.enqueue({
      queue: 'outreach',
      name: 'send_outreach',
      businessId,
      idempotencyKey: 'outreach:biz:e2e',
      payload: { conversationId: 'cnv_x' },
    });

    await waitFor(() => taskRow(db, id)?.status === 'succeeded');

    expect(seen).toEqual([id]);
    expect(taskRow(db, id)?.attempts).toBe(1);
    expect(JSON.parse(taskRow(db, id)?.output ?? 'null')).toEqual({ sent: true });
  });

  it('retries a failing processor instead of losing the job', async () => {
    db = createTestDatabase();
    const businessId = seedBusiness(db);
    const driver = new SqliteQueueDriver(db, {
      clock: () => new Date(),
      backoffMs: () => 60_000,
    });

    runtime = startWorker(
      'outreach',
      async () => {
        throw new Error('provider unavailable');
      },
      { db, driver, pollIntervalMs: 10, leaseMs: LEASE, handleSignals: false },
    );

    const { id } = await driver.enqueue({
      queue: 'outreach',
      name: 'send_outreach',
      businessId,
      idempotencyKey: 'outreach:biz:retry',
      maxAttempts: 3,
    });

    await waitFor(() => taskRow(db, id)?.status === 'pending' && (taskRow(db, id)?.attempts ?? 0) >= 1);

    const after = taskRow(db, id);
    expect(after?.status).toBe('pending');
    expect(after?.attempts).toBe(1);

    const error = db.sqlite
      .prepare('SELECT last_error FROM tasks WHERE id = ?')
      .get(id) as { last_error: string };
    expect(JSON.parse(error.last_error).message).toBe('provider unavailable');
  });

  it('is queue-isolated', async () => {
    db = createTestDatabase();
    const businessId = seedBusiness(db);
    const driver = new SqliteQueueDriver(db, { clock: () => new Date() });

    let calls = 0;
    runtime = startWorker(
      'research',
      async () => {
        calls += 1;
      },
      { db, driver, pollIntervalMs: 10, leaseMs: LEASE, handleSignals: false },
    );

    const { id } = await driver.enqueue({
      queue: 'outreach',
      name: 'send_outreach',
      businessId,
      idempotencyKey: 'outreach:biz:isolated',
    });

    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(calls).toBe(0);
    expect(taskRow(db, id)?.status).toBe('pending');
  });
});
