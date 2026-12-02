import { randomBytes } from 'node:crypto';
import type { QueueName } from '../../config/queues.js';
import type { DatabaseHandle } from '../../database/client.js';
import { ids } from '../../utils/id.js';
import type {
  ClaimedJob,
  ClaimOptions,
  EnqueueInput,
  EnqueueResult,
  FailureOutcome,
  JobFailure,
  QueueDriver,
} from '../contracts.js';

export interface SqliteDriverOptions {
  clock?: () => Date;
  /** Backoff in milliseconds for a given attempt count (1-based). */
  backoffMs?: (attempts: number) => number;
}

/** 30s, 60s, 120s … capped at 30 minutes. */
const DEFAULT_BACKOFF = (attempts: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);

interface TaskRow {
  id: string;
  business_id: string;
  queue: string;
  type: string;
  status: string;
  input: string | null;
  idempotency_key: string;
  attempts: number;
  max_attempts: number;
  priority: number;
  available_at: number;
  depends_on: string | null;
  lease_owner: string | null;
  lease_expires_at: number | null;
}

/**
 * Queue driver backed by the `tasks` table.
 *
 * Why this exists instead of Redis: the status change that causes a job and the
 * job row itself can be written in one transaction, which is the outbox
 * guarantee the plan asks for and which BullMQ cannot provide. SQLite's
 * single-writer serialisation makes the claim below atomic without a lock
 * service.
 *
 * All statements are synchronous (better-sqlite3); the interface is async only
 * so a networked driver can implement it later.
 */
export class SqliteQueueDriver implements QueueDriver {
  readonly name = 'sqlite' as const;

  private readonly clock: () => Date;
  private readonly backoffMs: (attempts: number) => number;

  constructor(
    private readonly db: DatabaseHandle,
    options: SqliteDriverOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.backoffMs = options.backoffMs ?? DEFAULT_BACKOFF;
  }

  async enqueue(input: EnqueueInput): Promise<EnqueueResult> {
    const now = this.clock();
    const id = input.id ?? ids.task();

    const info = this.db.sqlite
      .prepare(
        `INSERT INTO tasks
           (id, business_id, queue, type, status, input, idempotency_key,
            attempts, max_attempts, priority, available_at, depends_on, created_at)
         VALUES
           (@id, @businessId, @queue, @name, 'pending', @input, @key,
            0, @maxAttempts, @priority, @availableAt, @dependsOn, @createdAt)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      )
      .run({
        id,
        businessId: input.businessId,
        queue: input.queue,
        name: input.name,
        input: input.payload === undefined ? null : JSON.stringify(input.payload),
        key: input.idempotencyKey,
        maxAttempts: input.maxAttempts ?? 3,
        priority: input.priority ?? 0,
        availableAt: now.getTime() + (input.delayMs ?? 0),
        dependsOn: JSON.stringify(input.dependsOn ?? []),
        createdAt: now.getTime(),
      });

    if (info.changes === 0) {
      const existing = this.db.sqlite
        .prepare('SELECT id FROM tasks WHERE idempotency_key = ?')
        .get(input.idempotencyKey) as { id: string } | undefined;
      return { id: existing?.id ?? id, created: false };
    }

    return { id, created: true };
  }

  async claim(options: ClaimOptions): Promise<ClaimedJob[]> {
    const claimed: ClaimedJob[] = [];
    const limit = options.limit ?? 1;

    for (let i = 0; i < limit; i += 1) {
      const now = this.clock();
      const token = `${options.workerId}#${randomBytes(8).toString('hex')}`;

      // One statement: pick the highest-priority eligible row and claim it.
      // SQLite serialises writers, so two workers cannot both win.
      const row = this.db.sqlite
        .prepare(
          `UPDATE tasks
              SET status = 'claimed',
                  lease_owner = @token,
                  lease_expires_at = @expiresAt,
                  attempts = attempts + 1
            WHERE id = (
              SELECT t.id
                FROM tasks t
               WHERE t.queue = @queue
                 AND t.status = 'pending'
                 AND t.available_at <= @now
                 AND NOT EXISTS (
                   SELECT 1
                     FROM json_each(t.depends_on) d
                     JOIN tasks dep ON dep.id = d.value
                    WHERE dep.status <> 'succeeded'
                 )
               ORDER BY t.priority DESC, t.created_at ASC
               LIMIT 1
            )
          RETURNING *`,
        )
        .get({
          queue: options.queue,
          now: now.getTime(),
          expiresAt: now.getTime() + options.leaseMs,
          token,
        }) as TaskRow | undefined;

      if (!row) break;
      claimed.push(this.toClaimedJob(row, token));
    }

    return claimed;
  }

  async complete(jobId: string, leaseToken: string, output?: unknown): Promise<boolean> {
    const now = this.clock();
    const info = this.db.sqlite
      .prepare(
        `UPDATE tasks
            SET status = 'succeeded',
                output = @output,
                lease_owner = NULL,
                lease_expires_at = NULL,
                completed_at = @now
          WHERE id = @id
            AND lease_owner = @token
            AND status IN ('claimed', 'running')`,
      )
      .run({
        id: jobId,
        token: leaseToken,
        output: output === undefined ? null : JSON.stringify(output),
        now: now.getTime(),
      });

    return info.changes > 0;
  }

  async fail(jobId: string, leaseToken: string, failure: JobFailure): Promise<FailureOutcome> {
    const now = this.clock();
    const row = this.db.sqlite
      .prepare(
        `SELECT * FROM tasks
          WHERE id = ? AND lease_owner = ? AND status IN ('claimed', 'running')`,
      )
      .get(jobId, leaseToken) as TaskRow | undefined;

    if (!row) return 'lost';

    const retryable = failure.retryable ?? true;
    const exhausted = row.attempts >= row.max_attempts;
    const dead = !retryable || exhausted;

    this.db.sqlite
      .prepare(
        `UPDATE tasks
            SET status = @status,
                last_error = @error,
                lease_owner = NULL,
                lease_expires_at = NULL,
                available_at = @availableAt,
                completed_at = @completedAt
          WHERE id = @id AND lease_owner = @token`,
      )
      .run({
        id: jobId,
        token: leaseToken,
        status: dead ? 'dead' : 'pending',
        error: JSON.stringify({
          code: failure.code,
          message: failure.message,
          retryable,
          detail: failure.detail ?? null,
          at: now.toISOString(),
        }),
        availableAt: dead ? row.available_at : now.getTime() + this.backoffMs(row.attempts),
        completedAt: dead ? now.getTime() : null,
      });

    return dead ? 'dead' : 'retry';
  }

  async heartbeat(jobId: string, leaseToken: string, leaseMs: number): Promise<boolean> {
    const info = this.db.sqlite
      .prepare(
        `UPDATE tasks
            SET lease_expires_at = @expiresAt
          WHERE id = @id AND lease_owner = @token AND status IN ('claimed', 'running')`,
      )
      .run({ id: jobId, token: leaseToken, expiresAt: this.clock().getTime() + leaseMs });

    return info.changes > 0;
  }

  async reapExpiredLeases(): Promise<number> {
    const now = this.clock();
    const info = this.db.sqlite
      .prepare(
        `UPDATE tasks
            SET status = 'pending',
                lease_owner = NULL,
                lease_expires_at = NULL,
                available_at = @now
          WHERE status IN ('claimed', 'running')
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= @now`,
      )
      .run({ now: now.getTime() });

    return info.changes;
  }

  async close(): Promise<void> {
    /* The connection is owned by the caller; nothing to release. */
  }

  private toClaimedJob(row: TaskRow, token: string): ClaimedJob {
    return {
      id: row.id,
      queue: row.queue as QueueName,
      name: row.type,
      businessId: row.business_id,
      payload: row.input ? (JSON.parse(row.input) as Record<string, unknown>) : {},
      attemptsMade: row.attempts,
      maxAttempts: row.max_attempts,
      leaseToken: token,
    };
  }
}
