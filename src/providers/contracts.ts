/**
 * Provider contracts.
 *
 * Every external boundary sits behind one of these interfaces. Simulated and
 * production adapters implement the same shape, so the workflow services never
 * branch on `if (simulation)`. Providers are selected once, at the composition
 * root, by `src/providers/registry.ts`.
 *
 * `simulated: true` is not decoration: it is persisted on every record the
 * provider produces and surfaced by the API, so simulated activity can never be
 * confused with a real send or a real deployment (plan §8.1, §8.5).
 */

import type { ClassificationCategory } from '../domain/lifecycle.js';

export type ProviderMode = 'simulation' | 'production';

export interface ProviderMeta {
  /** Stable adapter name, e.g. `simulated-whatsapp`. */
  readonly name: string;
  readonly mode: ProviderMode;
  /** True only for simulation adapters. */
  readonly simulated: boolean;
}

export class ProviderModeMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderModeMismatchError';
  }
}

/* ------------------------------------------------------------------ */
/* WhatsApp / messaging                                                */
/* ------------------------------------------------------------------ */

export type OutboundKind = 'outreach' | 'followup' | 'preview';

export interface OutgoingMessage {
  businessId: string;
  conversationId: string;
  /** E.164 recipient. */
  phone: string;
  body: string;
  /** Deterministic key for this logical send. */
  idempotencyKey: string;
  /** Application-owned message row id, for correlation. */
  messageId: string;
  kind: OutboundKind;
  scenario?: string;
}

export type SendStatus = 'sent' | 'failed' | 'uncertain';

export interface SendMessageResult {
  provider: string;
  providerMessageId: string | null;
  status: SendStatus;
  simulated: boolean;
  sentAt: Date | null;
  error?: { code: string; message: string };
}

export interface IncomingMessage {
  provider: string;
  providerMessageId: string;
  fromPhone: string;
  text: string;
  messageType: 'text' | 'image' | 'document' | 'audio' | 'other';
  receivedAt: Date;
  simulated: boolean;
  scenario?: string;
}

export type IncomingHandler = (message: IncomingMessage) => Promise<void>;

export interface ConnectionStatus {
  provider: string;
  status: 'connected' | 'disconnected' | 'simulated';
}

export interface MessagingProvider {
  readonly meta: ProviderMeta;
  sendMessage(input: OutgoingMessage): Promise<SendMessageResult>;
  /** Used to reconcile an uncertain send without blindly re-sending. */
  queryMessage(providerMessageId: string): Promise<SendMessageResult | null>;
  /** Register the inbound handler. The listener returns control immediately. */
  onMessage(handler: IncomingHandler): void;
  getConnectionStatus(): Promise<ConnectionStatus>;
}

/* ------------------------------------------------------------------ */
/* Direct AI classification                                            */
/* ------------------------------------------------------------------ */

export interface ClassificationBusinessContext {
  name: string;
  category: string | null;
  location: string | null;
  website: string | null;
}

export interface ClassificationHistoryEntry {
  direction: 'inbound' | 'outbound';
  content: string;
}

export interface ClassificationInput {
  businessId: string;
  conversationId: string;
  messageId: string;
  messageText: string;
  /** Context for the model. Simulated providers ignore it. */
  business?: ClassificationBusinessContext;
  /** Recent conversation, oldest first. */
  history?: ClassificationHistoryEntry[];
  scenario?: string;
}

export interface ClassificationResult {
  provider: string;
  category: ClassificationCategory;
  /** 0..1. Below `MIN_INTERESTED_CONFIDENCE` an interested reply goes to a human. */
  confidence: number;
  reasoning: string;
  /** Model's short summary of what the recipient wants, when it provided one. */
  extractedIntent?: string;
  /** The model's own caution flag. Deterministic guards remain authoritative. */
  requiresHumanReview?: boolean;
  simulated: boolean;
}

export interface ClassificationProvider {
  readonly meta: ProviderMeta;
  classify(input: ClassificationInput): Promise<ClassificationResult>;
}

/* ------------------------------------------------------------------ */
/* Deployment                                                          */
/* ------------------------------------------------------------------ */

export interface DeploymentInput {
  businessId: string;
  taskId: string;
  workspaceDir: string;
  projectName: string;
  generationVersion: number;
  scenario?: string;
}

export interface DeploymentResult {
  provider: string;
  externalDeploymentId: string | null;
  url: string | null;
  status: 'deployed' | 'failed';
  simulated: boolean;
  error?: { code: string; message: string };
}

export type DeploymentState =
  | 'queued'
  | 'deploying'
  | 'deployed'
  | 'failed'
  | 'cancelled';

export interface DeploymentStatus {
  provider: string;
  externalDeploymentId: string;
  state: DeploymentState;
  url: string | null;
  error: { code: string; message: string } | null;
}

export interface DeploymentProvider {
  readonly meta: ProviderMeta;
  deploy(input: DeploymentInput): Promise<DeploymentResult>;
  /** Optional: ask the provider for the current state of a deployment. */
  getStatus?(deploymentId: string): Promise<DeploymentStatus | null>;
  /** Optional: stop a deployment that is still building. */
  cancel?(deploymentId: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* External agent execution (plan §10.2)                               */
/* ------------------------------------------------------------------ */

export type AgentRole = 'research' | 'design' | 'development';

export interface AgentExecutionRequest {
  executionId: string;
  taskId: string;
  businessId: string;
  agentRole: AgentRole;
  instructions: string;
  workspace: {
    root: string;
    workingDirectory: string;
  };
  context: Record<string, unknown>;
  callback: {
    baseUrl: string;
    token: string;
  };
  timeoutMs: number;
  scenario?: string;
}

export interface AgentExecutionResult {
  executionId: string;
  status: 'completed' | 'failed';
  summary?: string;
  output?: Record<string, unknown>;
  /** Workspace-relative artifact paths. */
  artifacts?: string[];
  error?: { code: string; message: string };
}

export interface AgentProgressEvent {
  message: string;
  payload?: Record<string, unknown>;
}

/**
 * The runner only *runs* work. It cannot mark a stage successful: the execution
 * manager validates the artifacts and advances the pipeline.
 */
export interface AgentRunner {
  readonly meta: ProviderMeta;
  execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult>;
  cancel(executionId: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Bundle                                                              */
/* ------------------------------------------------------------------ */

export interface ProviderBundle {
  readonly mode: ProviderMode;
  readonly messaging: MessagingProvider;
  readonly classification: ClassificationProvider;
  readonly deployment: DeploymentProvider;
  readonly agentRunner: AgentRunner;
}
