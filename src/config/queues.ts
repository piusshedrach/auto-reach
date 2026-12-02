/**
 * Queue configuration. Names and defaults live here; the BullMQ objects live in
 * `src/queues/`. Splitting them keeps `config/` free of library imports.
 */

import type { TaskType } from '../domain/task.js';

export const QUEUE_NAMES = [
  'outreach',
  'classification',
  'research',
  'development',
  'deployment',
  'followup',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

export interface QueueSettings {
  readonly description: string;
  /** Default worker concurrency. Raised per-queue as the pipeline matures. */
  readonly concurrency: number;
}

export const QUEUE_SETTINGS: Record<QueueName, QueueSettings> = {
  outreach: { description: 'Outbound WhatsApp messages', concurrency: 1 },
  classification: { description: 'Reply classification', concurrency: 2 },
  research: { description: 'Business research agents', concurrency: 2 },
  development: { description: 'Website development agents', concurrency: 1 },
  deployment: { description: 'Website deployment', concurrency: 1 },
  followup: { description: 'Timed follow-ups', concurrency: 1 },
};

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 30_000 },
  removeOnComplete: { age: 24 * 3600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 5_000 },
};

/**
 * The queue a task type is worked from. `send_preview` and `reconcile_send` are
 * messaging work, so they share the outreach queue rather than inventing new
 * workers for one job each.
 */
export const TASK_QUEUE: Record<TaskType, QueueName> = {
  send_outreach: 'outreach',
  send_followup: 'followup',
  send_preview: 'outreach',
  classify_reply: 'classification',
  research_business: 'research',
  design_website: 'development',
  develop_website: 'development',
  deploy_site: 'deployment',
  reconcile_send: 'outreach',
};
