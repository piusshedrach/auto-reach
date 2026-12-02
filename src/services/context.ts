import { join } from 'node:path';
import type { DatabaseHandle } from '../database/client.js';
import { AgentExecutionRepository } from '../database/repositories/agent-execution.repository.js';
import { BusinessRepository } from '../database/repositories/business.repository.js';
import { ConversationRepository } from '../database/repositories/conversation.repository.js';
import { DeploymentRepository } from '../database/repositories/deployment.repository.js';
import { EventRepository } from '../database/repositories/event.repository.js';
import { ImportRepository } from '../database/repositories/import.repository.js';
import { MessageRepository } from '../database/repositories/message.repository.js';
import { OutboxRepository } from '../database/repositories/outbox.repository.js';
import { PipelineRunRepository } from '../database/repositories/pipeline-run.repository.js';
import { ResearchPackageRepository } from '../database/repositories/research-package.repository.js';
import { SendAttemptRepository } from '../database/repositories/send-attempt.repository.js';
import { TaskRepository } from '../database/repositories/task.repository.js';
import {
  DEFAULT_FOLLOWUP_TEMPLATE,
  DEFAULT_OUTREACH_TEMPLATE,
  DEFAULT_PREVIEW_NUDGE_TEMPLATE,
  DEFAULT_PREVIEW_TEMPLATE,
  type MessageTemplate,
} from '../config/outreach.js';
import type { ProviderBundle } from '../providers/contracts.js';
import type { QueueDriver } from '../queues/contracts.js';
import { AgentExecutionService } from './agent-execution.service.js';
import { BusinessLifecycleService } from './business-lifecycle.service.js';
import { ClassificationService } from './classification.service.js';
import { DeploymentService } from './deployment.service.js';
import { FollowUpService } from './followup.service.js';
import { InboundService } from './inbound.service.js';
import { MessageDispatchService } from './message-dispatch.service.js';
import { OutboxService } from './outbox.service.js';
import { OutreachService } from './outreach.service.js';
import { PipelineService } from './pipeline.service.js';
import { StageCompletionService } from './stage-completion.service.js';
import { WorkspaceService } from './workspace.service.js';

export interface ServiceTemplates {
  outreach: MessageTemplate;
  followup: MessageTemplate;
  preview: MessageTemplate;
  previewNudge: MessageTemplate;
}

export interface CreateServiceContextInput {
  db: DatabaseHandle;
  driver: QueueDriver;
  providers: ProviderBundle;
  workspaceRoot: string;
  callbackBaseUrl?: string;
  clock?: () => Date;
  templates?: Partial<ServiceTemplates>;
  /** Operator copy for the preview message; `PREVIEW_MESSAGE_TEMPLATE`. */
  previewMessageBody?: string;
  followUpDelayMs?: number;
  previewFollowUpDelayMs?: number;
  retryDelayMs?: number;
  reconcileDelayMs?: number;
}

export interface ServiceContext {
  db: DatabaseHandle;
  driver: QueueDriver;
  providers: ProviderBundle;
  workspace: WorkspaceService;
  templates: ServiceTemplates;
  simulated: boolean;

  businesses: BusinessRepository;
  imports: ImportRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  sendAttempts: SendAttemptRepository;
  tasks: TaskRepository;
  pipelineRuns: PipelineRunRepository;
  executions: AgentExecutionRepository;
  researchPackages: ResearchPackageRepository;
  deployments: DeploymentRepository;
  events: EventRepository;
  outboxRepo: OutboxRepository;

  lifecycle: BusinessLifecycleService;
  outbox: OutboxService;
  outreach: OutreachService;
  followUps: FollowUpService;
  pipeline: PipelineService;
  stageCompletion: StageCompletionService;
  execution: AgentExecutionService;
  classification: ClassificationService;
  inbound: InboundService;
  messageDispatch: MessageDispatchService;
  deployment: DeploymentService;
}

/**
 * Composition root for workflow services. The HTTP app and every worker build
 * the same graph, so a job cannot take a different path depending on which
 * process picked it up.
 */
export function createServiceContext(input: CreateServiceContextInput): ServiceContext {
  const clock = input.clock ?? (() => new Date());
  const simulated = input.providers.mode === 'simulation';

  const businesses = new BusinessRepository(input.db);
  const imports = new ImportRepository(input.db);
  const conversations = new ConversationRepository(input.db);
  const messages = new MessageRepository(input.db);
  const sendAttempts = new SendAttemptRepository(input.db);
  const tasks = new TaskRepository(input.db);
  const pipelineRuns = new PipelineRunRepository(input.db);
  const executions = new AgentExecutionRepository(input.db);
  const researchPackages = new ResearchPackageRepository(input.db);
  const deployments = new DeploymentRepository(input.db);
  const events = new EventRepository(input.db);
  const outboxRepo = new OutboxRepository(input.db);

  const workspace = new WorkspaceService(input.workspaceRoot);
  const lifecycle = new BusinessLifecycleService(input.db, businesses, clock);
  const outbox = new OutboxService(outboxRepo, input.driver, clock);

  const templates: ServiceTemplates = {
    outreach: input.templates?.outreach ?? DEFAULT_OUTREACH_TEMPLATE,
    followup: input.templates?.followup ?? DEFAULT_FOLLOWUP_TEMPLATE,
    preview:
      input.templates?.preview ??
      (input.previewMessageBody === undefined
        ? DEFAULT_PREVIEW_TEMPLATE
        : { id: 'preview.env.v1', body: input.previewMessageBody }),
    previewNudge: input.templates?.previewNudge ?? DEFAULT_PREVIEW_NUDGE_TEMPLATE,
  };

  const outreach = new OutreachService({
    businesses,
    conversations,
    tasks,
    lifecycle,
    outbox,
    events,
    messaging: input.providers.messaging,
    template: templates.outreach,
    simulated,
    clock,
  });

  const followUps = new FollowUpService({
    businesses,
    conversations,
    events,
    outbox,
    messaging: input.providers.messaging,
    template: templates.followup,
    simulated,
    clock,
    scheduledDelayMs: input.followUpDelayMs,
    previewDelayMs: input.previewFollowUpDelayMs,
  });

  const pipeline = new PipelineService({
    businesses,
    conversations,
    pipelineRuns,
    lifecycle,
    outbox,
    events,
    workspace,
    followUps,
    simulated,
    clock,
    previewFollowUpDelayMs: input.previewFollowUpDelayMs,
  });

  const stageCompletion = new StageCompletionService({
    executions,
    businesses,
    pipelineRuns,
    pipeline,
    workspace,
    researchPackages,
  });

  const execution = new AgentExecutionService({
    executions,
    tasks,
    simulated,
    callbackBaseUrl: input.callbackBaseUrl ?? 'http://127.0.0.1:3000',
    clock,
    onCompleted: (row, result) => stageCompletion.onCompleted(row, result),
    onFailed: (row, error) => stageCompletion.onFailed(row, error),
    onReviewRequested: (row, review) => stageCompletion.onReviewRequested(row, review),
  });

  const classification = new ClassificationService({
    businesses,
    messages,
    tasks,
    lifecycle,
    outbox,
    events,
    provider: input.providers.classification,
    followUps,
    pipeline,
    simulated,
    clock,
  });

  const inbound = new InboundService({
    businesses,
    conversations,
    messages,
    lifecycle,
    outbox,
    events,
    clock,
  });

  const messageDispatch = new MessageDispatchService({
    businesses,
    conversations,
    messages,
    sendAttempts,
    tasks,
    lifecycle,
    outbox,
    events,
    messaging: input.providers.messaging,
    simulated,
    clock,
    retryDelayMs: input.retryDelayMs,
    reconcileDelayMs: input.reconcileDelayMs,
  });

  const deployment = new DeploymentService({
    businesses,
    deployments,
    pipelineRuns,
    events,
    pipeline,
    workspace,
    provider: input.providers.deployment,
    simulated,
    clock,
  });

  // The provider's inbound listener feeds the same normalisation path the real
  // adapter will use. Simulation calls it through `injectIncoming`.
  input.providers.messaging.onMessage(async (message) => {
    await inbound.handleInbound(message);
  });

  return {
    db: input.db,
    driver: input.driver,
    providers: input.providers,
    workspace,
    templates,
    simulated,
    businesses,
    imports,
    conversations,
    messages,
    sendAttempts,
    tasks,
    pipelineRuns,
    executions,
    researchPackages,
    deployments,
    events,
    outboxRepo,
    lifecycle,
    outbox,
    outreach,
    followUps,
    pipeline,
    stageCompletion,
    execution,
    classification,
    inbound,
    messageDispatch,
    deployment,
  };
}

/** Default workspace root for a data directory. */
export function defaultWorkspaceRoot(dataDir: string): string {
  return join(dataDir, 'businesses');
}
