/**
 * Auto-Reach — task contract.
 *
 * A task is one durable unit of work. It is written to disk (or SQLite) before
 * anything acts on it, and its status is the only record that the work exists.
 *
 * Deliberately NOT included here:
 *   - BullMQ job options. The queue is a directory of files or one table.
 *     Redis buys nothing at this scale and costs a daemon.
 *   - Retry policy. That is `maxAttempts` plus backoff computed by the worker.
 *   - Agent output shapes. Those live with each agent's artifact contract,
 *     because an agent's output is validated separately from the task.
 *
 * Validation rule that matters: an agent may never report its own success.
 * The worker validates the artifact against a schema and only then marks the
 * task `succeeded`. This file defines the task; it does not define "done".
 */

import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Identifiers                                                         */
/* ------------------------------------------------------------------ */

const IsoDateTime = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO-8601 datetime');

const TaskId = z.string().regex(/^tsk_[a-z0-9]{16,}$/, 'task id must look like tsk_<16+>');
const BusinessId = z.string().regex(/^biz_[a-z0-9]{8,}$/, 'business id must look like biz_<8+>');
const RunId = z.string().regex(/^run_[a-z0-9]{8,}$/, 'run id must look like run_<8+>');
const ConversationId = z.string().regex(/^cnv_[a-z0-9]{8,}$/);
const MessageId = z.string().regex(/^msg_[a-z0-9]{8,}$/);

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

export const TASK_STATUSES = [
  'pending', // in the queue, not claimed
  'claimed', // a worker holds a lease but has not started
  'running', // worker is executing
  'succeeded', // artifact validated
  'failed', // attempt failed, retryable
  'dead', // attempts exhausted — needs a human or an escalation agent
  'cancelled', // superseded (business opted out, run cancelled, duplicate)
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = [
  'succeeded',
  'dead',
  'cancelled',
];

export function isTerminalTaskStatus(s: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(s);
}

/* ------------------------------------------------------------------ */
/* Shared fields                                                       */
/* ------------------------------------------------------------------ */

const Lease = z.object({
  /** Worker identity: hostname + pid, or a worker name. */
  owner: z.string().min(1).max(200),
  /** After this instant the task may be reclaimed by another worker. */
  expiresAt: IsoDateTime,
});

const TaskError = z.object({
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(2000),
  /** Whether a retry could plausibly succeed. `false` forces `dead`. */
  retryable: z.boolean(),
  /** Free-form detail: stderr tail, stack, agent transcript path. */
  detail: z.string().max(20000).nullable(),
  at: IsoDateTime,
});

const base = {
  id: TaskId,
  businessId: BusinessId,
  pipelineRunId: RunId.nullable(),
  status: z.enum(TASK_STATUSES as unknown as [TaskStatus, ...TaskStatus[]]),
  /** Attempts consumed so far. Incremented when a worker starts, not when it fails. */
  attempts: z.number().int().min(0),
  maxAttempts: z.number().int().min(1).max(10),
  /**
   * The same logical unit of work always produces the same key.
   * A second enqueue with a key that already exists is a no-op, not a duplicate.
   */
  idempotencyKey: z.string().min(1).max(200),
  /** Task ids that must reach `succeeded` before this one may be claimed. */
  dependsOn: z.array(TaskId).max(20),
  /** Higher runs first among tasks that are otherwise eligible. */
  priority: z.number().int().min(0).max(100),
  /** Not eligible before this instant. Used for follow-up timers and backoff. */
  availableAt: IsoDateTime,
  lease: Lease.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  error: TaskError.nullable(),
} as const;

/* ------------------------------------------------------------------ */
/* Task types — payload is a discriminated union on `type`             */
/* ------------------------------------------------------------------ */

export const TASK_TYPES = [
  'send_outreach',
  'send_followup',
  'send_preview',
  'classify_reply',
  'research_business',
  'design_website',
  'develop_website',
  'deploy_site',
  'reconcile_send',
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

/** Deterministic work. Handled by a script, never by an agent. */
export const DETERMINISTIC_TASK_TYPES: readonly TaskType[] = [
  'send_outreach',
  'send_followup',
  'send_preview',
  'classify_reply',
  'deploy_site',
  'reconcile_send',
];

/** Open-ended work. Handled by an agent, validated by a script. */
export const AGENT_TASK_TYPES: readonly TaskType[] = [
  'research_business',
  'design_website',
  'develop_website',
];

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

export const Task = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('send_outreach'),
    payload: z.object({
      conversationId: ConversationId,
      messageBody: z.string().min(1).max(4096),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('send_followup'),
    payload: z.object({
      conversationId: ConversationId,
      /** Why this follow-up exists: no_reply | scheduled | preview_nudge. */
      reason: z.enum(['no_reply', 'scheduled', 'preview_nudge']),
      /**
       * Rendered when the follow-up was scheduled. Present for `no_reply` and
       * `scheduled`; absent for `preview_nudge`, whose body the worker renders
       * from the deployment so the URL cannot drift.
       */
      messageBody: z.string().min(1).max(4096).optional(),
      /** Required for `preview_nudge`: the deployment whose URL is announced. */
      deploymentId: z.string().min(1).optional(),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('send_preview'),
    payload: z.object({
      conversationId: ConversationId,
      /** The confirmed deployment; the worker reads its URL at send time. */
      deploymentId: z.string().min(1),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('classify_reply'),
    payload: z.object({
      conversationId: ConversationId,
      messageId: MessageId,
      messageText: z.string().min(1).max(8000),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('research_business'),
    payload: z.object({
      generationVersion: z.number().int().min(1),
      /** Absolute path to `data/businesses/<id>/`. Never derived from a name. */
      workspaceDir: z.string().min(1),
      /** Business facts the agent may use, already validated by import. */
      knownFacts: z.object({
        name: z.string(),
        category: z.string().nullable(),
        city: z.string().nullable(),
        website: z.string().nullable(),
      }),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('design_website'),
    payload: z.object({
      generationVersion: z.number().int().min(1),
      workspaceDir: z.string().min(1),
      /** Path to the validated research artifact. */
      researchArtifact: z.string().min(1),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('develop_website'),
    payload: z.object({
      generationVersion: z.number().int().min(1),
      workspaceDir: z.string().min(1),
      templateId: z.string().min(1),
      /** Path to the validated design artifact. */
      designArtifact: z.string().min(1),
      /** Bounded repair cycle: >0 means this is a fix of a failed build. */
      repairAttempt: z.number().int().min(0).max(3),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('deploy_site'),
    payload: z.object({
      generationVersion: z.number().int().min(1),
      workspaceDir: z.string().min(1),
      projectName: z.string().min(1).max(100),
    }),
  }),

  z.object({
    ...base,
    type: z.literal('reconcile_send'),
    payload: z.object({
      conversationId: ConversationId,
      messageId: MessageId,
      /** When the uncertain send was attempted, so the provider can be queried. */
      attemptedAt: IsoDateTime,
    }),
  }),
]);

export type Task = z.infer<typeof Task>;

/**
 * A task before it enters the queue. The worker fills the runtime fields.
 * Distributive on purpose: a plain `Omit<Union, K>` collapses the discriminated
 * union into one object whose `payload` is the union of all payloads.
 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type TaskDraft = DistributiveOmit<
  Task,
  'status' | 'attempts' | 'lease' | 'createdAt' | 'updatedAt' | 'error'
>;

export type TaskOfType<T extends TaskType> = Extract<Task, { type: T }>;

/* ------------------------------------------------------------------ */
/* Idempotency keys — the only defence against double-sends            */
/* ------------------------------------------------------------------ */

export const idempotencyKey = {
  outreach: (businessId: string, campaignId: string) => `outreach:${businessId}:${campaignId}`,
  followup: (businessId: string, generationVersion: number) =>
    `followup:${businessId}:${generationVersion}`,
  preview: (businessId: string, generationVersion: number) =>
    `preview:${businessId}:${generationVersion}`,
  classification: (messageId: string) => `classification:${messageId}`,
  research: (businessId: string, generationVersion: number) =>
    `research:${businessId}:${generationVersion}`,
  design: (businessId: string, generationVersion: number) =>
    `design:${businessId}:${generationVersion}`,
  development: (businessId: string, generationVersion: number) =>
    `development:${businessId}:${generationVersion}`,
  deployment: (businessId: string, generationVersion: number) =>
    `deployment:${businessId}:${generationVersion}`,
  reconcile: (messageId: string) => `reconcile:${messageId}`,
} as const;

/* ------------------------------------------------------------------ */
/* Eligibility — the one query every worker runs                       */
/* ------------------------------------------------------------------ */

export interface ClaimableQuery {
  status: TaskStatus;
  availableAt: string;
  dependsOn: readonly string[];
}

/**
 * A task is claimable when it is pending, its timer has passed, and every
 * dependency has succeeded. `succeededDeps` is passed in rather than looked up
 * so this stays a pure function.
 */
export function isClaimable(
  task: ClaimableQuery,
  succeededDeps: ReadonlySet<string>,
  now: Date,
): boolean {
  if (task.status !== 'pending') return false;
  if (Date.parse(task.availableAt) > now.getTime()) return false;
  return task.dependsOn.every((d) => succeededDeps.has(d));
}
