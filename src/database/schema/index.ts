/**
 * Drizzle schema — SQLite is the source of truth for business and workflow
 * state (plan §5.2).
 *
 * Deviations from the plan's column list are additive only and are recorded as
 * decision D-03 in `docs/implementation/IMPLEMENTATION_PROGRESS.md`:
 *   - `tasks` gains idempotency, attempt, lease, and scheduling columns.
 *   - `businesses` gains `resume_state` for the human-review state machine.
 */

import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = () => new Date();

/* ------------------------------------------------------------------ */
/* imports                                                             */
/* ------------------------------------------------------------------ */

export const imports = sqliteTable('imports', {
  id: text('id').primaryKey(),
  filename: text('filename').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  successfulRows: integer('successful_rows').notNull().default(0),
  failedRows: integer('failed_rows').notNull().default(0),
  status: text('status').notNull().default('pending'),
  /** Per-row failures. Never discarded (plan §6.1). */
  errors: text('errors', { mode: 'json' }).$type<unknown[]>().notNull().default([]),
  /**
   * Full per-row outcome (created | duplicate | invalid), including rows that
   * succeeded. `errors` is the failure subset, kept for cheap querying.
   */
  report: text('report', { mode: 'json' }).$type<unknown[]>().notNull().default([]),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
});

/* ------------------------------------------------------------------ */
/* businesses                                                          */
/* ------------------------------------------------------------------ */

export const businesses = sqliteTable(
  'businesses',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** Normalised (E.164 where possible). Not unique: distinct businesses may share a number. */
    phone: text('phone').notNull(),
    email: text('email'),
    /** Optional website supplied by the import; research treats it as a starting point, not truth. */
    website: text('website'),
    location: text('location'),
    category: text('category'),
    status: text('status').notNull(),
    /** Destination for `review.approved` while parked in `human_review`. */
    resumeState: text('resume_state'),
    /** When the armed follow-up timer becomes eligible. */
    followUpDueAt: integer('follow_up_due_at', { mode: 'timestamp_ms' }),
    importId: text('import_id').references(() => imports.id),
    workspacePath: text('workspace_path').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    index('businesses_phone_idx').on(t.phone),
    index('businesses_status_idx').on(t.status),
    index('businesses_import_idx').on(t.importId),
    index('businesses_category_idx').on(t.category),
  ],
);

/* ------------------------------------------------------------------ */
/* conversations and messages                                          */
/* ------------------------------------------------------------------ */

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    provider: text('provider').notNull(),
    providerChatId: text('provider_chat_id').notNull(),
    lastMessageAt: integer('last_message_at', { mode: 'timestamp_ms' }),
    /** Provider mode that created this conversation (plan §8.5). */
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    uniqueIndex('conversations_provider_chat_uq').on(t.provider, t.providerChatId),
    index('conversations_business_idx').on(t.businessId),
  ],
);

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    /** Nullable for unmatched senders — we must never lose an inbound message. */
    businessId: text('business_id').references(() => businesses.id),
    conversationId: text('conversation_id').references(() => conversations.id),
    providerMessageId: text('provider_message_id'),
    direction: text('direction').notNull(),
    messageType: text('message_type').notNull(),
    /** The task that produced this outbound row, for retry/reconcile correlation. */
    taskId: text('task_id'),
    /** outreach | followup | preview, for outbound rows. */
    outboundKind: text('outbound_kind'),
    content: text('content'),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    /** Latest deterministic classification, written by the classification worker. */
    classification: text('classification', { mode: 'json' }).$type<Record<string, unknown>>(),
    classificationConfidence: real('classification_confidence'),
    classifiedAt: integer('classified_at', { mode: 'timestamp_ms' }),
    /** True when the row came from a simulated provider (plan §8.5). */
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    receivedAt: integer('received_at', { mode: 'timestamp_ms' }),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    // SQLite permits multiple NULLs in a unique index, so unmatched provider ids are fine.
    uniqueIndex('messages_provider_message_uq').on(t.providerMessageId),
    index('messages_business_idx').on(t.businessId),
    index('messages_conversation_idx').on(t.conversationId),
  ],
);

/* ------------------------------------------------------------------ */
/* tasks                                                               */
/* ------------------------------------------------------------------ */

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    /** Logical queue: outreach | classification | research | development | deployment | followup. */
    queue: text('queue').notNull(),
    type: text('type').notNull(),
    status: text('status').notNull().default('pending'),
    input: text('input', { mode: 'json' }).$type<Record<string, unknown>>(),
    output: text('output', { mode: 'json' }).$type<Record<string, unknown>>(),

    /** Duplicate enqueue with the same key is a no-op, not a second send. */
    idempotencyKey: text('idempotency_key').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    priority: integer('priority').notNull().default(0),
    availableAt: integer('available_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    /** Task ids that must reach `succeeded` before this one may be claimed. */
    dependsOn: text('depends_on', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** `<workerId>#<random token>` — the claim, and proof of the claim. */
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: integer('lease_expires_at', { mode: 'timestamp_ms' }),
    lastError: text('last_error', { mode: 'json' }).$type<Record<string, unknown>>(),

    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    uniqueIndex('tasks_idempotency_key_uq').on(t.idempotencyKey),
    index('tasks_claim_idx').on(t.queue, t.status, t.availableAt),
    index('tasks_business_idx').on(t.businessId),
  ],
);

/* ------------------------------------------------------------------ */
/* agent executions                                                    */
/* ------------------------------------------------------------------ */

export const agentExecutions = sqliteTable(
  'agent_executions',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').references(() => tasks.id),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    agentType: text('agent_type').notNull(),
    provider: text('provider').notNull(),
    /** Non-secret execution configuration only. */
    providerConfig: text('provider_config', { mode: 'json' }).$type<Record<string, unknown>>(),
    status: text('status').notNull().default('queued'),
    processId: integer('process_id'),
    workspacePath: text('workspace_path').notNull(),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }),
    lastHeartbeatAt: integer('last_heartbeat_at', { mode: 'timestamp_ms' }),
    /** When the execution manager will consider this execution timed out. */
    timeoutAt: integer('timeout_at', { mode: 'timestamp_ms' }),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    result: text('result', { mode: 'json' }).$type<Record<string, unknown>>(),
    error: text('error', { mode: 'json' }).$type<Record<string, unknown>>(),
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    index('agent_executions_task_idx').on(t.taskId),
    index('agent_executions_status_idx').on(t.status),
  ],
);

export const agentExecutionLogs = sqliteTable(
  'agent_execution_logs',
  {
    id: text('id').primaryKey(),
    executionId: text('execution_id')
      .notNull()
      .references(() => agentExecutions.id),
    level: text('level').notNull().default('info'),
    message: text('message').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [index('agent_execution_logs_execution_idx').on(t.executionId)],
);

/* ------------------------------------------------------------------ */
/* deployments                                                         */
/* ------------------------------------------------------------------ */

export const deployments = sqliteTable(
  'deployments',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    taskId: text('task_id').references(() => tasks.id),
    provider: text('provider').notNull(),
    externalDeploymentId: text('external_deployment_id'),
    url: text('url'),
    status: text('status').notNull().default('pending'),
    generationVersion: integer('generation_version').notNull().default(1),
    /** True when this is a simulation fixture URL, never a public deployment. */
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    error: text('error', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('deployments_business_idx').on(t.businessId)],
);

/* ------------------------------------------------------------------ */
/* pipeline runs (one website generation)                              */
/* ------------------------------------------------------------------ */

export const pipelineRuns = sqliteTable(
  'pipeline_runs',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    status: text('status').notNull().default('queued'),
    generationVersion: integer('generation_version').notNull().default(1),
    /** Attempts at the current stage, reset when a stage advances. */
    stageAttempts: integer('stage_attempts').notNull().default(0),
    maxStageAttempts: integer('max_stage_attempts').notNull().default(3),
    currentStage: text('current_stage'),
    researchArtifact: text('research_artifact'),
    designArtifact: text('design_artifact'),
    websiteDir: text('website_dir'),
    previewUrl: text('preview_url'),
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    lastError: text('last_error', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('pipeline_runs_business_idx').on(t.businessId),
    index('pipeline_runs_status_idx').on(t.status),
  ],
);

/* ------------------------------------------------------------------ */
/* research packages (structured results of a research execution)      */
/* ------------------------------------------------------------------ */

export const researchPackages = sqliteTable(
  'research_packages',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    /** One generation version has one accepted-or-parked package per run. */
    pipelineRunId: text('pipeline_run_id')
      .notNull()
      .references(() => pipelineRuns.id),
    executionId: text('execution_id').references(() => agentExecutions.id),
    /** complete | partial. A partial package never advances on its own. */
    status: text('status').notNull(),
    provider: text('provider').notNull(),
    artifactPath: text('artifact_path').notNull(),
    notesPath: text('notes_path').notNull(),
    package: text('package', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** Why a partial package is parked; empty when complete. */
    missingInformation: text('missing_information', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    uniqueIndex('research_packages_run_uq').on(t.pipelineRunId),
    index('research_packages_business_idx').on(t.businessId),
  ],
);

/* ------------------------------------------------------------------ */
/* assets (metadata only — binaries live on disk)                      */
/* ------------------------------------------------------------------ */

export const assets = sqliteTable(
  'assets',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    assetType: text('asset_type').notNull(),
    originalFilename: text('original_filename'),
    localPath: text('local_path').notNull(),
    mimeType: text('mime_type'),
    sourceUrl: text('source_url'),
    sourceReference: text('source_reference'),
    /** verified | inferred | unavailable | conflicting (plan §8.2). */
    verificationStatus: text('verification_status').notNull().default('unverified'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [index('assets_business_idx').on(t.businessId)],
);

/* ------------------------------------------------------------------ */
/* events and outbox                                                   */
/* ------------------------------------------------------------------ */

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id').references(() => businesses.id),
    type: text('type').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    index('events_business_idx').on(t.businessId),
    index('events_type_idx').on(t.type),
  ],
);

export const outbox = sqliteTable(
  'outbox',
  {
    id: text('id').primaryKey(),
    topic: text('topic').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: integer('available_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('outbox_status_available_idx').on(t.status, t.availableAt)],
);

/* ------------------------------------------------------------------ */
/* suppression and send evidence                                       */
/* ------------------------------------------------------------------ */

export const optOuts = sqliteTable(
  'opt_outs',
  {
    id: text('id').primaryKey(),
    phone: text('phone').notNull(),
    reason: text('reason'),
    source: text('source'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex('opt_outs_phone_uq').on(t.phone)],
);

/**
 * Durable record of every outbound attempt. A queue job is never the only
 * evidence that a message was sent (plan §5.3).
 */
export const messageSendAttempts = sqliteTable(
  'message_send_attempts',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').references(() => messages.id),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id),
    provider: text('provider').notNull(),
    attempt: integer('attempt').notNull(),
    status: text('status').notNull(),
    providerMessageId: text('provider_message_id'),
    error: text('error', { mode: 'json' }).$type<Record<string, unknown>>(),
    simulated: integer('simulated', { mode: 'boolean' }).notNull().default(false),
    scenario: text('scenario'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (t) => [
    index('message_send_attempts_business_idx').on(t.businessId),
    uniqueIndex('message_send_attempts_message_attempt_uq').on(t.messageId, t.attempt),
  ],
);

/* ------------------------------------------------------------------ */
/* inferred types                                                      */
/* ------------------------------------------------------------------ */

export type BusinessRow = typeof businesses.$inferSelect;
export type NewBusinessRow = typeof businesses.$inferInsert;
export type ImportRow = typeof imports.$inferSelect;
export type NewImportRow = typeof imports.$inferInsert;
export type TaskRow = typeof tasks.$inferSelect;
export type NewTaskRow = typeof tasks.$inferInsert;
export type EventRow = typeof events.$inferSelect;
export type NewEventRow = typeof events.$inferInsert;
export type ConversationRow = typeof conversations.$inferSelect;
export type NewConversationRow = typeof conversations.$inferInsert;
export type MessageRow = typeof messages.$inferSelect;
export type NewMessageRow = typeof messages.$inferInsert;
export type SendAttemptRow = typeof messageSendAttempts.$inferSelect;
export type PipelineRunRow = typeof pipelineRuns.$inferSelect;
export type NewPipelineRunRow = typeof pipelineRuns.$inferInsert;
export type ResearchPackageRow = typeof researchPackages.$inferSelect;
export type AgentExecutionRow = typeof agentExecutions.$inferSelect;
export type AgentExecutionLogRow = typeof agentExecutionLogs.$inferSelect;
export type DeploymentRow = typeof deployments.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
