# Implementation Execution Plan
# AI-Powered Business Outreach & Website Generation Platform

**Document type:** Engineering Execution Specification  
**Purpose:** Direct implementation instructions for AI coding agents and software engineers  
**Architecture:** Local-first, event-driven application  
**Backend:** Node.js + TypeScript + Express  
**Database:** SQLite + Drizzle ORM  
**Queue:** Redis + BullMQ  
**AI execution:** Pluggable direct API and external agent providers  
**Deployment:** Vercel initially  
**Storage:** Local filesystem

---

# 1. Implementation Objective

Build a functioning application that automates the following workflow:

1. Import business leads from a CSV file.
2. Send an initial WhatsApp outreach message to eligible businesses.
3. Receive and persist incoming WhatsApp responses.
4. Classify responses using a configurable AI model provider.
5. Identify businesses that express interest.
6. Add interested businesses to a research queue.
7. Launch a configurable external research agent.
8. Collect business information, sources, logos, images, services, branding, and other relevant assets.
9. Notify the backend when research is complete.
10. Validate the research results.
11. Add the business to the website development queue.
12. Launch a configurable coding agent to customize an existing website template.
13. Receive the coding agent's completion notification.
14. Validate the generated website.
15. Deploy the website using the configured deployment provider.
16. Save the deployment URL.
17. Add the business to the WhatsApp follow-up queue.
18. Send the preview URL to the business when messaging is permitted.

The system must work as an application-controlled pipeline.

**The application owns the workflow. AI agents execute tasks. The application validates their outputs and decides what happens next.**

The implementation must not be tightly coupled to OpenCode, OpenRouter, OpenAI, or any particular WhatsApp library.

# 2. Instructions to the Coding Agent

These instructions apply throughout the implementation.

## 2.1 Inspect before modifying

Before writing code:

1. Inspect the complete existing repository.
2. Identify the existing framework, language, package manager, and project structure.
3. Identify any existing WhatsApp integration, including its actual library, authentication method, and message-listening implementation.
4. Identify existing website templates and their framework.
5. Identify existing environment configuration and deployment integrations.
6. Identify reusable modules and existing conventions.
7. Produce a short implementation assessment.

Do not assume the repository is empty.

Do not replace existing functionality simply because a different implementation is more familiar.

If an existing module already satisfies a requirement, reuse it where appropriate.

If the repository contains an existing WhatsApp implementation, wrap it behind the new provider interface rather than unnecessarily replacing it.

## 2.2 Implementation rules

- Use TypeScript throughout the backend.
- Use Express.js for the HTTP application.
- Use SQLite as the persistent application database.
- Use Drizzle ORM for database access and migrations.
- Use Redis and BullMQ for asynchronous jobs.
- Use dependency injection or explicit module construction rather than global mutable state.
- Keep provider-specific code inside provider adapters.
- Keep business workflow logic inside application services.
- Use Zod or an equivalent runtime validation library for external inputs and agent outputs.
- Use structured logging.
- Write automated tests for important business logic.
- Never hardcode API keys, model names, executable paths, or provider-specific settings.
- Never allow an agent to directly control the entire application workflow.
- Do not use mock implementations as if they were production integrations.
- Clearly identify incomplete integrations and their configuration requirements.

## 2.3 Execution discipline

Implement the project in the phases defined in this document.

At the end of each phase:

1. Run the relevant tests.
2. Run TypeScript type checking.
3. Run linting if configured.
4. Verify the acceptance criteria.
5. Fix discovered errors.
6. Update the implementation notes.
7. Report what was completed and what remains.

Do not proceed past a failed phase without identifying and resolving the blocker.

Do not generate the entire application in one uncontrolled implementation pass.

# 3. Initial Repository Assessment

**First task: inspect the repository. Do not begin implementing features until this assessment is complete.**

Create:

`docs/implementation/REPOSITORY_ASSESSMENT.md`

The document must contain:

- Existing project structure.
- Existing backend and frontend frameworks.
- Existing database configuration.
- Existing WhatsApp integration and how it works.
- Existing website templates.
- Existing deployment functionality.
- Existing authentication and configuration mechanisms.
- Components that can be reused.
- Components that need to be created.
- Potential implementation conflicts.
- Recommended changes to the proposed directory structure.

After completing the assessment, create:

`docs/implementation/IMPLEMENTATION_PROGRESS.md`

This file must track:

- Current phase.
- Completed tasks.
- Incomplete tasks.
- Tests executed.
- Known issues.
- Decisions made.
- Next implementation task.

Update this file after every implementation phase.

# 4. Target Project Structure

Adapt this structure to the existing repository where necessary.

```text
business-outreach/
│
├── src/
│   ├── app.ts
│   ├── server.ts
│   │
│   ├── config/
│   │   ├── env.ts
│   │   ├── agents.ts
│   │   ├── queues.ts
│   │   └── templates.ts
│   │
│   ├── database/
│   │   ├── client.ts
│   │   ├── schema/
│   │   ├── migrations/
│   │   └── repositories/
│   │
│   ├── modules/
│   │   ├── businesses/
│   │   ├── imports/
│   │   ├── conversations/
│   │   ├── outreach/
│   │   ├── classification/
│   │   ├── research/
│   │   ├── generation/
│   │   ├── deployments/
│   │   └── assets/
│   │
│   ├── agents/
│   │   ├── contracts/
│   │   ├── registry/
│   │   ├── providers/
│   │   │   ├── direct-api/
│   │   │   └── external-cli/
│   │   ├── executors/
│   │   └── tools/
│   │
│   ├── whatsapp/
│   │   ├── contracts/
│   │   ├── adapters/
│   │   └── handlers/
│   │
│   ├── queues/
│   │   ├── definitions/
│   │   ├── producers/
│   │   └── workers/
│   │
│   ├── deployment/
│   │   ├── contracts/
│   │   ├── providers/
│   │   └── services/
│   │
│   ├── events/
│   ├── services/
│   ├── api/
│   ├── middleware/
│   └── utils/
│
├── workers/
│   ├── outreach.worker.ts
│   ├── classification.worker.ts
│   ├── research.worker.ts
│   ├── development.worker.ts
│   ├── deployment.worker.ts
│   └── followup.worker.ts
│
├── data/
│   ├── imports/
│   ├── businesses/
│   ├── generated/
│   ├── logs/
│   └── database.sqlite
│
├── templates/
│
├── scripts/
├── tests/
├── docs/
│   └── implementation/
│
├── .env.example
├── package.json
└── tsconfig.json
```

Keep the frontend/dashboard separate if it already exists. Do not let dashboard implementation delay the core automation pipeline.

# 5. Phase 1 — Application Foundation

**Objective:** Establish the application, database, configuration, and queue infrastructure.

## 5.1 Initialize the backend

Create or configure:

- Node.js project.
- TypeScript configuration.
- Express application.
- Environment configuration.
- Structured logging.
- Error-handling middleware.
- Request validation middleware.
- Health-check endpoint.

Create:

- `src/app.ts`
- `src/server.ts`
- `src/config/env.ts`

The Express application should be constructible independently from the server startup code. This allows API tests without starting every background service.

Create a health endpoint:

`GET /health`

It should report application status and the connection state of required dependencies.

Do not expose credentials or sensitive configuration through the health response.

## 5.2 Configure SQLite and Drizzle

Create:

- SQLite database client.
- Drizzle configuration.
- Initial migration.
- Repository layer.
- Migration scripts.

SQLite must be the source of truth for business and workflow state.

Use foreign keys, appropriate indexes, and transaction boundaries.

## 5.3 Implement the initial database schema

Create the following tables.

### businesses

| Field | Purpose |
|---|---|
| id | Unique business ID |
| name | Business name |
| phone | Normalized WhatsApp number |
| email | Optional email |
| location | Business location |
| category | Business category |
| status | Current workflow status |
| import_id | Original import reference |
| workspace_path | Business workspace |
| created_at | Creation timestamp |
| updated_at | Last update |

Add a unique or duplicate-detection strategy for business phone numbers. Do not silently discard potentially distinct businesses that share a number.

### imports

| Field | Purpose |
|---|---|
| id | Import ID |
| filename | Original filename |
| total_rows | Number of CSV rows |
| successful_rows | Successfully imported rows |
| failed_rows | Failed rows |
| status | Import status |
| created_at | Import timestamp |

### conversations

| Field | Purpose |
|---|---|
| id | Conversation ID |
| business_id | Related business |
| provider | WhatsApp provider |
| provider_chat_id | Provider conversation identifier |
| last_message_at | Latest message timestamp |

### messages

| Field | Purpose |
|---|---|
| id | Internal message ID |
| business_id | Related business, nullable for unmatched senders |
| conversation_id | Related conversation |
| provider_message_id | External message ID |
| direction | Incoming or outgoing |
| message_type | Initial outreach, reply, follow-up, etc. |
| content | Message content |
| delivery_status | Pending, sent, delivered, failed, etc. |
| received_at | Incoming timestamp |
| sent_at | Outgoing timestamp |

Add a uniqueness constraint for provider message IDs where available to prevent duplicate incoming-message processing.

### tasks

| Field | Purpose |
|---|---|
| id | Logical task ID |
| business_id | Related business |
| type | Research, development, deployment, etc. |
| status | Task state |
| input | Task input JSON |
| output | Task output JSON |
| created_at | Creation timestamp |
| completed_at | Completion timestamp |

### agent_executions

| Field | Purpose |
|---|---|
| id | Execution ID |
| task_id | Related task |
| business_id | Related business |
| agent_type | Research, development, etc. |
| provider | Provider identifier |
| provider_config | Non-secret execution configuration |
| status | Execution status |
| process_id | Local process ID, if applicable |
| workspace_path | Assigned workspace |
| started_at | Start timestamp |
| last_heartbeat_at | Last heartbeat |
| completed_at | Completion timestamp |
| result | Structured result JSON |
| error | Error information |

### deployments

| Field | Purpose |
|---|---|
| id | Deployment ID |
| business_id | Related business |
| task_id | Related development task |
| provider | Deployment provider |
| external_deployment_id | Provider deployment ID |
| url | Preview URL |
| status | Deployment status |
| created_at | Timestamp |
| completed_at | Completion timestamp |

### assets

Store asset metadata, not the binary files themselves.

Fields should include:

- ID.
- Business ID.
- Asset type.
- Original filename.
- Local path.
- MIME type.
- Source URL.
- Source reference.
- Verification status.
- Created timestamp.

### events and outbox

Create persistent event and outbox tables.

The outbox must support reliable publication of workflow events to BullMQ.

### Additional required tables

Implement:

- `opt_outs` or an equivalent persistent suppression mechanism.
- `agent_execution_logs` or an equivalent execution-log mechanism.
- `message_send_attempts` or an equivalent durable outbound-message record.

Do not rely on a BullMQ job record as the only evidence that an external message was sent.

## 5.4 Implement business repositories and services

Create repository methods for:

- Create business.
- Get business by ID.
- Find business by normalized phone number.
- Update business.
- List businesses by status.
- Update business status through a validated transition service.

Implement business lifecycle transitions centrally.

Agents and workers must not directly issue arbitrary status updates.

## 5.5 Configure Redis and BullMQ

Create separate queue definitions:

- `outreach`
- `classification`
- `research`
- `development`
- `deployment`
- `followup`

Create shared queue configuration and connection management.

Create worker startup scripts.

Suggested package scripts:

```json
{
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc",
    "start": "node dist/server.js",
    "worker:outreach": "tsx workers/outreach.worker.ts",
    "worker:classification": "tsx workers/classification.worker.ts",
    "worker:research": "tsx workers/research.worker.ts",
    "worker:development": "tsx workers/development.worker.ts",
    "worker:deployment": "tsx workers/deployment.worker.ts",
    "worker:followup": "tsx workers/followup.worker.ts",
    "db:migrate": "drizzle-kit migrate",
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

Adjust commands to the selected package manager and actual project setup.

## Phase 1 acceptance criteria

- Application starts successfully.
- Database initializes and migrations execute.
- Redis connection works.
- Health endpoint responds.
- A business can be created and retrieved.
- CSV import can be represented by an import record.
- A test BullMQ job can be enqueued and processed.
- Database transactions and repositories have automated tests.

Do not implement AI functionality yet.

# 6. Phase 2 — CSV Import and Business Management

**Objective:** Import leads reliably and make them available to the workflow.

## 6.1 CSV importer

Implement:

`POST /api/imports`

The endpoint should accept a CSV file.

The importer must:

1. Validate the uploaded file.
2. Parse the CSV.
3. Normalize column names.
4. Identify business name and phone number columns.
5. Support optional email, location, category, and other useful fields.
6. Normalize phone numbers.
7. Validate each row independently.
8. Detect duplicates.
9. Persist valid businesses.
10. Record invalid rows and reasons.
11. Produce an import summary.

Do not assume every CSV uses identical column names.

Support configurable column mapping or an import preview step if the CSV format is ambiguous.

Never silently discard failed rows.

## 6.2 Business API

Implement:

- `GET /api/businesses`
- `GET /api/businesses/:id`
- `PATCH /api/businesses/:id`
- `GET /api/businesses/:id/history`

Allow filtering by status, category, and import.

## 6.3 Workspace creation

Every business must have an isolated workspace.

Create a service that generates a stable workspace path:

```text
data/businesses/{businessId}/
    research/
    assets/
    design/
    website/
    logs/
```

Create directories when a business is first created or when a stage requires them.

Do not derive filesystem paths directly from business names.

## Phase 2 acceptance criteria

- CSV files can be uploaded.
- Valid rows create business records.
- Invalid rows are reported.
- Duplicate handling is deterministic.
- Business records can be viewed and updated.
- Every business receives an isolated workspace.
- Reimporting the same CSV does not unintentionally create duplicate businesses.

# 7. Phase 3 — Simulated End-to-End Pipeline

**Objective:** Prove that the application can orchestrate the complete business workflow before connecting any real external provider.

This phase is mandatory. Complete it after the foundation and business-data phases, and before implementing real WhatsApp, direct AI, external-agent, or deployment integrations.

The purpose is to validate the application's own workflow, state transitions, persistence, queues, callbacks, artifact validation, retries, and recovery independently of external services. A successful simulation does not prove that a real WhatsApp account, model API, agent CLI, or deployment provider works. Those integrations must be implemented and tested separately in later phases.

## 8.1 Simulation mode and safety boundary

Implement an explicit application mode, for example:

```env
APP_MODE=simulation
```

Use a validated enum such as `simulation | production` rather than loosely interpreting arbitrary strings.

Requirements:

- Simulation mode must be explicit and visible in logs, execution records, API responses, and dashboard status.
- Simulated providers must implement the same contracts that their real counterparts will implement.
- Register simulated providers through the same provider registries and dependency-injection boundaries used by production providers.
- Do not scatter `if (simulation)` branches throughout business workflow services. Select providers at composition/configuration boundaries.
- Every simulated result must carry an explicit `simulated: true` marker or equivalent provider metadata.
- Never describe a simulated message as sent to a real WhatsApp recipient.
- Never describe a simulated deployment as a real deployment or expose its fixture URL as a publicly deployed website.
- Simulation mode must not initialize real WhatsApp sessions, call real model APIs, launch real research/development agents, or invoke Vercel.
- Add defensive checks so a misconfigured simulation run cannot fall through to a real provider.
- Production mode must not silently fall back to simulated providers when a real provider is unavailable. Fail with a clear configuration error instead.
- Use synthetic test businesses and fixture data. Do not use the imported production lead list for automated simulation sends.

## 8.2 Implement contract-compatible simulated providers

Create deterministic test/simulation implementations for the following boundaries:

| Boundary | Simulated behavior |
|---|---|
| WhatsApp | Record an outbound message as simulated; provide a controlled way to inject an incoming reply |
| Direct AI classification | Return configured classification results for fixture messages, including interested, automated, rejection, ambiguous, and opt-out cases |
| External agent execution | Simulate start, progress, completion, failure, timeout, and cancellation through the normal execution manager and callback services |
| Research | Produce a valid fixture research package with sources and asset metadata |
| Pre-design | Produce valid design specification, website content, and image-selection fixtures |
| Development | Populate an isolated fixture website workspace and produce generation/build reports; run the real local validation/build command where practical, without invoking a remote service |
| Deployment | Return a clearly marked simulated deployment result and non-public fixture preview URL; never call Vercel |
| Follow-up | Record a simulated follow-up send attempt and message; never send it externally |

The simulated providers must satisfy the same TypeScript interfaces as the production adapters. Avoid a second, simplified workflow that bypasses application services.

Keep fixture scenarios deterministic and configurable. Tests should be able to select the expected result without depending on random behavior or real model interpretation.

## 8.3 Run the complete simulated workflow

Build a controlled scenario that exercises this sequence:

1. Create or import a synthetic business.
2. Mark the business eligible for a simulated outreach attempt.
3. Enqueue the normal outreach job.
4. Have the simulated WhatsApp provider record the outbound message.
5. Inject a fixture incoming response through the same message-normalization and persistence path used by the real provider.
6. Enqueue and process classification through the normal classification worker.
7. Apply the deterministic workflow rules for the selected classification.
8. For an interested response, enqueue research.
9. Start a simulated external-agent execution and record progress.
10. Have the simulated research agent write the expected research artifacts.
11. Submit completion through the same authenticated completion service/API path used by a real agent.
12. Validate the research package and advance to pre-design only when valid.
13. Produce and validate the design package.
14. Run the development stage in an isolated business workspace.
15. Validate the generated website and build report.
16. Create a simulated deployment record and result.
17. Persist the simulated preview URL.
18. Enqueue the follow-up job.
19. Record the simulated WhatsApp follow-up attempt without contacting an external recipient.

The workflow must use the real application services, repositories, lifecycle transition rules, outbox dispatcher, BullMQ queues, workers, execution manager, callback validation, and artifact validators. Only the external provider boundaries are simulated.

## 8.4 Exercise non-happy-path scenarios

At minimum, add deterministic scenarios for:

- Automated acknowledgement: do not start research.
- Not interested: do not start research or follow-up.
- Ambiguous response: route to human review.
- Opt-out: persist suppression and cancel pending promotional sends.
- Invalid research artifact: block pre-design.
- Missing or invalid design artifact: block development.
- Failed website build: block deployment.
- Failed deployment: do not enqueue follow-up.
- Duplicate incoming message event: process it once.
- Duplicate completion callback: advance the workflow once.
- Worker retry: do not duplicate logical tasks or side effects.
- Agent timeout and cancellation: persist the correct terminal state.
- Process exit without a completion callback: mark completion as missing.
- Application restart with pending outbox events and unfinished executions: reconcile without launching duplicate work.
- Follow-up attempted after opt-out: block the send.

Test uncertain external-send behavior at the application-service level. The simulation should prove that the application records and reconciles send attempts; it must not claim to prove the real provider's delivery semantics.

## 8.5 Simulation observability

Persist and expose enough information to distinguish simulated activity from real activity:

- Provider name and provider mode.
- Simulation scenario/fixture identifier.
- Task and execution IDs.
- Business ID.
- Simulated message records and send attempts.
- Callback events.
- Artifact paths and validation outcomes.
- Simulated deployment record and fixture URL.
- Failure and retry history.

Use the existing event history and execution detail mechanisms where possible rather than creating a parallel observability system.

## Phase 3 acceptance criteria

- Every simulated provider implements the same contract as its production counterpart.
- Simulation mode cannot invoke real WhatsApp, AI API, external agent, or deployment services.
- Production mode cannot silently use simulated providers.
- The complete happy-path workflow runs through the actual application services and queues.
- The system records every stage and advances each logical stage exactly once.
- Non-happy-path scenarios block or route work correctly.
- Duplicate events, retries, callbacks, cancellation, timeout, and restart recovery are tested.
- Simulated records are visibly and persistently marked as simulated.
- No real message is sent and no real website is deployed during this phase.

**Gate:** The complete workflow is demonstrably functional with simulated providers. Do not begin real provider integration until this gate passes.

# 8. Phase 4 — WhatsApp Provider and Outreach

**Objective:** Connect WhatsApp independently of the rest of the application.

## 8.1 Inspect the existing integration

If the repository contains an existing WhatsApp implementation, document its behavior and wrap it behind the provider interface.

Do not assume a specific WhatsApp library.

If there is no reusable implementation, select and document the provider before implementing it.

The adapter must isolate library-specific behavior.

## 8.2 Implement the provider contract

Create a contract similar to:

```typescript
interface WhatsAppProvider {
  connect(): Promise<void>;

  disconnect(): Promise<void>;

  sendMessage(
    input: OutgoingMessage
  ): Promise<SendMessageResult>;

  onMessage(
    handler: (message: IncomingMessage) => Promise<void>
  ): void;

  getConnectionStatus(): Promise<ConnectionStatus>;
}
```

Normalize provider messages into application-owned types.

Do not expose provider-specific message objects to business modules.

## 8.3 Implement the outreach service

Create a configurable outreach template.

Example:

```text
Good afternoon. My name is Pius.

I came across your business and wanted to reach out regarding a website proposal.

I would love to share a sample with you. Would this be a suitable number to send it to?
```

This is an example only. The actual message must be configurable.

Implement:

- Message template storage/configuration.
- Template variable replacement.
- Recipient eligibility checks.
- Outbound message persistence.
- Send attempt tracking.
- Provider response persistence.
- Rate limiting.
- Failure handling.
- Retry handling.

## 8.4 Outreach queue

When a business is approved for outreach, create an outreach job.

The outreach worker must:

1. Load the business.
2. Check its current status.
3. Check whether the recipient is eligible for the message.
4. Check suppression and opt-out records.
5. Create a durable send attempt.
6. Send through the configured WhatsApp adapter.
7. Persist the provider response.
8. Update the business state.
9. Record the result.

Do not send duplicate messages because a worker retried after an uncertain provider response.

If the provider does not support idempotency, use an explicit uncertain-send state and reconciliation strategy rather than blindly retrying.

## 8.5 Incoming messages

The WhatsApp listener must not perform lengthy AI processing.

When a message arrives:

1. Normalize the message.
2. Check for an existing provider message ID.
3. Identify the sender.
4. Match the sender to a business.
5. Persist the message.
6. Create or update the conversation.
7. Enqueue a classification job if appropriate.
8. Return control to the listener.

Unknown senders should be stored and made available for review.

## 8.6 Opt-out handling

Recognize explicit opt-out requests and persist them immediately.

A suppressed recipient must not be sent further automated promotional messages unless an appropriate new permission is established.

Implement a persistent suppression check before every automated send, not only during CSV import.

Also respect applicable WhatsApp platform rules, messaging windows, template requirements, and recipient permissions. A phone number in a CSV is not, by itself, proof of permission to send automated promotional messages.

## Phase 4 acceptance criteria

- WhatsApp connects through the selected adapter.
- Outbound messages can be sent to an eligible test recipient.
- Incoming messages are persisted.
- Duplicate incoming events are handled safely.
- Unknown senders are retained for review.
- Opt-outs prevent subsequent automated outreach.
- Provider-specific code is isolated from business logic.

# 9. Phase 5 — Direct AI Provider Infrastructure and Classification

**Objective:** Build a provider-independent interface for direct model API calls and implement message classification.

## 9.1 Create AI contracts

Create shared types for:

- AI provider configuration.
- Model request.
- Structured model response.
- Usage metadata.
- Provider error.
- Timeout and retry settings.

A direct model provider should expose a contract similar to:

```typescript
interface DirectAIProvider {
  generateStructured<T>(
    request: StructuredAIRequest
  ): Promise<StructuredAIResult<T>>;
}
```

Implement an OpenAI-compatible provider.

Configure it so that OpenRouter and OpenAI can be selected through configuration.

Do not put OpenRouter-specific logic in the classification service.

The service should depend on the generic provider contract.

## 9.2 Provider configuration

Create configuration for:

```typescript
interface AIProviderConfig {
  provider: string;
  model: string;
  baseURL?: string;
  apiKeyEnv: string;
  timeoutMs?: number;
  maxRetries?: number;
}
```

Read secrets from environment variables.

Never store API keys in the database or pass them to external agents.

## 9.3 Classification service

Create a classification task that receives:

- Business information.
- Recent conversation history.
- Incoming message.
- Previous classification, if available.

The model must return validated structured JSON.

Suggested classification categories:

```typescript
type MessageClassification =
  | "interested"
  | "not_interested"
  | "automated_reply"
  | "requesting_information"
  | "requesting_call"
  | "follow_up_later"
  | "opt_out"
  | "ambiguous"
  | "other";
```

The output should also include:

```typescript
interface ClassificationResult {
  category: MessageClassification;
  confidence: number;
  reasoning: string;
  extractedIntent?: string;
  requiresHumanReview: boolean;
}
```

The exact categories may be extended, but they must remain documented and validated.

The classifier must distinguish:

- Automated acknowledgements.
- Genuine human responses.
- Positive interest.
- Requests for more information.
- Rejection.
- Requests to contact later.
- Explicit opt-outs.
- Ambiguous responses.

Do not assume a short response such as "Okay" automatically means interest.

Do not allow model reasoning to trigger arbitrary application operations.

## 9.4 Classification workflow

When a classification job is received:

1. Load the message and conversation.
2. Load the related business.
3. Select the configured classification provider.
4. Construct the classification request.
5. Call the provider.
6. Validate the structured result.
7. Persist the classification.
8. Apply deterministic application rules.
9. Update business status through the lifecycle service.
10. Enqueue the next job if appropriate.

Example:

```text
interested
    -> research_pending
    -> research queue

not_interested
    -> not_interested

automated_reply
    -> awaiting_response

ambiguous
    -> human_review

opt_out
    -> suppression record
    -> cancel pending promotional sends
```

A request for more information should not automatically trigger website research unless the workflow rules explicitly allow it.

## Phase 5 acceptance criteria

- OpenAI-compatible provider works.
- OpenRouter can be configured without changing classification logic.
- Model output is schema-validated.
- Classification results are persisted.
- Interested responses create research jobs.
- Opt-outs are handled deterministically.
- Ambiguous messages enter human review.
- Classification failures can be retried safely.

# 10. Phase 6 — External Agent Execution Infrastructure

**Objective:** Build the central system that launches, monitors, communicates with, and replaces external AI agents.

This is a foundational requirement. Research and development must use the same generic execution infrastructure.

## 10.1 Separate logical agents from providers

Define logical agent roles:

- `research`
- `pre_design`
- `development`
- `content_validation`

Each role must have an independently configurable provider.

Example:

```typescript
const agentConfig = {
  research: {
    provider: "opencode",
    executionMode: "cli",
    model: process.env.RESEARCH_MODEL
  },

  preDesign: {
    provider: "opencode",
    executionMode: "cli",
    model: process.env.PREDESIGN_MODEL
  },

  development: {
    provider: "opencode",
    executionMode: "cli",
    model: process.env.DEVELOPMENT_MODEL
  },

  contentValidation: {
    provider: "openrouter",
    executionMode: "api",
    model: process.env.VALIDATION_MODEL
  }
};
```

These are examples. The actual provider registry must support arbitrary registered providers.

The implementation must allow:

- Different providers for research and development.
- Different model configurations for the same provider.
- Different concurrency settings for different agent roles.
- Replacing one provider without rewriting workflow services.

## 10.2 Implement execution contracts

Create a generic execution request:

```typescript
interface AgentExecutionRequest {
  executionId: string;
  taskId: string;
  businessId: string;
  agentRole: string;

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
}
```

Create a provider-neutral execution result:

```typescript
interface AgentExecutionResult {
  executionId: string;
  status: "completed" | "failed";
  summary?: string;
  output?: Record<string, unknown>;
  artifacts?: string[];
  error?: {
    code: string;
    message: string;
  };
}
```

## 10.3 Implement provider interfaces

Separate direct API providers from long-running external agent providers.

```typescript
interface ExternalAgentProvider {
  start(
    request: AgentExecutionRequest
  ): Promise<{
    executionId: string;
    providerExecutionId?: string;
  }>;

  cancel(executionId: string): Promise<void>;

  getStatus(
    executionId: string
  ): Promise<AgentExecutionStatus>;
}
```

Implement a provider registry:

```typescript
interface AgentProviderRegistry {
  register(
    name: string,
    provider: ExternalAgentProvider
  ): void;

  get(name: string): ExternalAgentProvider;
}
```

Unknown providers must produce a clear configuration error.

Do not add provider-specific conditionals throughout the research and development workers.

## 10.4 Implement process supervision

Create a process supervisor responsible for:

- Starting CLI processes.
- Assigning execution IDs.
- Setting working directories.
- Passing approved environment variables.
- Capturing standard output and standard error.
- Recording process IDs.
- Tracking start and exit times.
- Detecting non-zero exit codes.
- Enforcing timeouts.
- Terminating cancelled executions.
- Reporting unexpected process exits.

Use a process creation method appropriate to the operating system.

For Node.js, `child_process.spawn` is suitable for a local CLI adapter.

Use argument arrays rather than interpolating untrusted text into shell commands.

Do not assume all agent CLIs have identical commands or flags. The OpenCode adapter must be implemented against the actual installed CLI version and its supported invocation interface.

The process supervisor must not assume that a zero exit code means the assigned business task succeeded.

## 10.5 Implement the OpenCode adapter

Implement OpenCode as one provider adapter.

Its responsibilities:

1. Verify that the configured executable exists.
2. Verify the configured invocation is supported.
3. Prepare the agent workspace.
4. Prepare the prompt and task context.
5. Configure the completion-tool integration.
6. Start the process.
7. Capture logs.
8. Monitor execution.
9. Handle cancellation and timeout.
10. Report process lifecycle events to the execution manager.

Keep OpenCode-specific command construction inside this adapter.

Do not make research or development services call OpenCode directly.

## 10.6 Implement agent execution persistence

Every execution must be recorded before the process starts.

Execution statuses:

```typescript
type ExecutionStatus =
  | "queued"
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "completion_missing";
```

Persist:

- Execution ID.
- Task ID.
- Business ID.
- Agent role.
- Provider.
- Provider mode (`simulation` or `production`).
- Non-secret provider configuration.
- Workspace.
- Process ID.
- Status.
- Start timestamp.
- Last heartbeat.
- Completion timestamp.
- Result.
- Error.
- Log references.

## 10.7 Implement the agent communication tools

Agents must have a standardized way to communicate with the backend.

Implement these logical tools:

### `get_business_context`

Returns approved business context for the current execution.

### `report_task_progress`

Reports execution progress and a human-readable message.

### `report_task_completion`

Reports that the assigned task has completed successfully.

### `report_task_failure`

Reports task failure and relevant error information.

### `request_human_review`

Requests a human decision when information is missing, conflicting, or uncertain.

Every tool must be scoped to the active execution.

An agent must not be able to report completion for an unrelated business or task.

## 10.8 Implement the completion callback API

Create:

`POST /api/agent-executions/:executionId/complete`

Also create:

- `POST /api/agent-executions/:executionId/progress`
- `POST /api/agent-executions/:executionId/failure`
- `POST /api/agent-executions/:executionId/review`

The backend must:

1. Authenticate the execution token.
2. Load the execution record.
3. Verify the task and business association.
4. Verify the execution is in an acceptable state.
5. Validate the payload.
6. Validate artifact paths.
7. Persist the result.
8. Mark the execution completed or failed.
9. Update the logical task.
10. Trigger the next workflow action through the event/outbox system.

The completion endpoint must be idempotent.

Repeated callbacks must not enqueue duplicate development or deployment jobs.

Do not expose a general-purpose unauthenticated endpoint for agents.

## 10.9 MCP and HTTP integration

Implement a common agent tool server using MCP where supported.

MCP should expose the logical tools described above.

However, MCP must not be a hard dependency of the orchestration architecture.

For providers that cannot connect to MCP, provide an authenticated HTTP callback or provider-specific tool adapter.

All communication methods must invoke the same internal application services.

Do not implement separate business logic for MCP and HTTP.

## 10.10 Process exit versus task completion

Treat these as separate signals.

- Callback received with valid completion payload: task completion candidate.
- Process exits successfully without callback: `completion_missing`.
- Process exits with an error: failed execution unless a valid completed result was already persisted.
- Process remains active past timeout: terminate and mark timed out.
- Callback received after cancellation or timeout: reject or record for manual reconciliation.

The backend must validate outputs before advancing the workflow.

## 10.11 Separate agent processes

The architecture must allow separate worker processes for:

- Research.
- Pre-design.
- Development.

For example:

```text
Terminal 1: Research worker
Terminal 2: Development worker
Terminal 3: Express API
Terminal 4: Classification and other workers
```

The application should not require a human to manually type prompts into these terminals.

Workers should launch the configured CLI processes automatically.

Separate terminals are an operational convenience. Correctness must not depend on a visible terminal window remaining open.

On Windows, support native process management.

## Phase 6 acceptance criteria

Create a test agent provider that simulates a long-running agent.

Verify that:

1. A BullMQ job creates an execution record.
2. The provider starts a process or simulated execution.
3. Progress is recorded.
4. The completion tool reaches the backend.
5. The backend validates the completion.
6. The task is marked completed.
7. The next job is enqueued exactly once.
8. A duplicate completion callback does not create a duplicate job.
9. A process exit without callback is detected.
10. A timeout is detected.
11. An execution can be cancelled.
12. An unknown provider fails cleanly.

Then implement and test the real OpenCode adapter.

# 11. Phase 7 — Business Research Workflow

**Objective:** Allow an external research agent to investigate an interested business and produce a structured research package.

## 11.1 Research queue

When the application determines that a business is ready for research:

1. Create a research task.
2. Update the business status to `research_pending`.
3. Publish a research job through the outbox.
4. The research worker picks up the job.
5. The worker loads the business and task.
6. The worker prepares the research workspace.
7. The worker selects the configured research provider.
8. The worker creates an execution record.
9. The provider starts the research agent.

The worker must not wait for the entire research operation to finish.

## 11.2 Research agent instructions

Create a reusable research prompt template under:

`src/modules/research/prompts/`

The agent must investigate:

- Official business name.
- Business description.
- Business category.
- Services offered.
- Business location.
- Public contact information.
- Official website.
- Official social profiles.
- Logo.
- Brand colors, if identifiable.
- Facility or business photographs.
- Founders or management, where publicly verifiable.
- Other relevant information useful for creating a business website.

Research must prioritize official sources.

Every important claim should have a source reference.

Distinguish between:

- Verified information.
- Inferred information.
- Unavailable information.
- Conflicting information.

Do not fabricate information or assets.

Do not represent an unofficial image as an official company asset.

Do not treat an AI-generated image as an authentic photograph of a real business or its staff.

## 11.3 Required research artifacts

The agent must create:

```text
research/
    research.json
    sources.json
    notes.md
```

Downloaded assets should be stored in:

```text
assets/
    logo/
    facility/
    management/
    other/
```

Example research structure:

```json
{
  "business": {
    "name": "Example Business",
    "description": "",
    "category": "",
    "location": "",
    "contact": {}
  },
  "services": [],
  "branding": {
    "logo": null,
    "colors": [],
    "confidence": "unknown"
  },
  "images": [],
  "management": [],
  "socialProfiles": [],
  "website": null,
  "verification": {
    "status": "partial",
    "missingInformation": []
  }
}
```

The actual schema must be defined in code and validated.

Each source should include:

- Source URL.
- Page title.
- Source type.
- Access date.
- Claims supported.
- Verification notes.

## 11.4 Research completion

The research agent must call `report_task_completion` after saving its artifacts.

The backend must:

1. Verify the active execution.
2. Verify the research files exist.
3. Validate JSON against the research schema.
4. Validate source references.
5. Validate asset paths.
6. Check for missing critical fields.
7. Save the result.
8. Mark the task completed or partially completed.
9. Decide whether to request human review or enqueue pre-design.

Do not automatically advance incomplete or invalid research packages.

## Phase 7 acceptance criteria

- An interested test business enters the research queue.
- A research worker starts an external agent.
- The agent can access its assigned context.
- The agent can write its research package.
- The agent can report progress.
- The agent can request human review.
- The completion callback reaches the backend.
- Research artifacts are validated and persisted.
- Invalid or incomplete research does not automatically proceed to development.

# 12. Phase 8 — Pre-design and Website Generation

**Objective:** Turn approved business research into a personalized website based on an existing template.

Separate pre-design from implementation.

These are logically distinct tasks and must be independently configurable.

## 12.1 Template registry

Create a template registry.

Each template should declare:

- Template ID.
- Business categories supported.
- Framework.
- Template directory.
- Required configuration.
- Build command.
- Validation command.
- Required environment variables.
- Version.

Example:

```typescript
interface WebsiteTemplate {
  id: string;
  name: string;
  categories: string[];
  framework: string;
  sourceDirectory: string;
  buildCommand: string;
  requiredFields: string[];
}
```

The application should select a suitable template based on business category and configuration.

Do not let the coding agent arbitrarily select or modify unrelated templates.

## 12.2 Pre-design agent

The pre-design agent receives:

- Approved research package.
- Available business assets.
- Selected template information.
- Design constraints.
- Workspace details.

It must produce:

```text
design/
    design-spec.json
    website-content.json
    image-selection.json
    design-notes.md
```

The design specification should include:

- Brand direction.
- Color palette.
- Typography recommendations.
- Homepage structure.
- Section ordering.
- Content hierarchy.
- Image placement.
- Calls to action.
- Relevant services.
- Layout recommendations.

The pre-design agent must not implement the website.

It should return a structured design package.

Validate the design package before passing it to development.

## 12.3 Development agent

The development worker receives:

- Approved research.
- Approved design specification.
- Website content.
- Asset references.
- Selected template.
- Implementation instructions.
- Isolated website workspace.

The development agent must:

1. Inspect the selected template.
2. Read the approved design specification.
3. Copy or create an isolated project workspace.
4. Customize branding.
5. Integrate approved assets.
6. Populate website content.
7. Adapt sections and layout.
8. Ensure responsive behavior.
9. Preserve existing template functionality.
10. Run the production build.
11. Run applicable checks.
12. Produce a generation report.
13. Produce a build report.
14. Call the completion tool.

The agent must not deploy the website.

The agent must not modify global templates directly.

Each business must have its own generated website workspace.

## 12.4 Website output

The generated website should contain:

```text
website/
    src/
    public/
    package.json
    design-spec.json
    generation-report.json
    build-report.json
```

The actual structure depends on the selected template framework.

## 12.5 Development validation

The backend must verify:

- Required files exist.
- The selected template has not been unintentionally modified.
- Build command completed successfully.
- Build output exists.
- Required assets are available.
- Required content is present.
- No forbidden workspace paths were referenced.
- Generation report exists.

If the build fails, allow a configurable repair cycle.

A repair cycle should create a new bounded task or execution associated with the same logical development task.

Do not retry forever.

## Phase 8 acceptance criteria

- A business with approved research can enter pre-design.
- Pre-design produces a valid design package.
- Development uses the configured template.
- Development runs in an isolated workspace.
- The generated website builds successfully.
- The agent reports completion.
- The backend validates the output.
- A failed build does not trigger deployment.

# 13. Phase 9 — Deployment

**Objective:** Deploy a validated website using an independent deployment provider.

## 13.1 Deployment provider contract

Create:

```typescript
interface DeploymentProvider {
  deploy(
    request: DeploymentRequest
  ): Promise<DeploymentResult>;

  getStatus(
    deploymentId: string
  ): Promise<DeploymentStatus>;

  cancel?(
    deploymentId: string
  ): Promise<void>;
}
```

Implement Vercel as the first provider.

Keep Vercel-specific functionality inside its adapter.

The application should be able to replace Vercel with another deployment provider later.

## 13.2 Deployment worker

The deployment worker must:

1. Receive a deployment job.
2. Load the business and development task.
3. Verify development validation succeeded.
4. Locate the generated website workspace.
5. Create a deployment record.
6. Invoke the configured deployment provider.
7. Track deployment progress.
8. Retrieve the preview URL.
9. Validate the URL.
10. Persist deployment results.
11. Mark the business as deployed.
12. Enqueue the follow-up job through the outbox.

Do not deploy projects with failed validation.

Do not expose deployment tokens to research agents.

Do not let development agents independently trigger production deployment.

## 13.3 Deployment configuration

The deployment provider must support:

- Token configuration.
- Project or team configuration where required.
- Project naming strategy.
- Preview deployment.
- Deployment status checks.
- Deployment URL retrieval.
- Error reporting.

Do not assume a deployment has succeeded merely because a command was accepted.

## Phase 9 acceptance criteria

- A validated website enters the deployment queue.
- Vercel receives the correct project workspace.
- Deployment status is tracked.
- A preview URL is retrieved and persisted.
- Failed deployments do not enqueue WhatsApp follow-ups.
- Duplicate deployment jobs do not create uncontrolled duplicate deployments.

# 14. Phase 10 — WhatsApp Follow-up

**Objective:** Send the deployed preview URL to the relevant business.

## 14.1 Follow-up queue

A follow-up job should be created only after a deployment has been confirmed successful.

The worker must:

1. Load the business.
2. Load the successful deployment.
3. Check recipient eligibility.
4. Check opt-out and suppression records.
5. Check messaging restrictions and applicable platform requirements.
6. Select the follow-up template.
7. Substitute the preview URL.
8. Create a durable send attempt.
9. Send through the WhatsApp provider.
10. Persist the result.
11. Update the business status.

Example message:

```text
Hello, we've completed the website sample we mentioned earlier.

You can take a look here:

[PREVIEW_URL]

We'd love to hear what you think.
```

Make the message configurable.

Do not send a preview URL if deployment validation failed or the URL is missing.

Do not send automatically when the recipient is opted out or the message is otherwise ineligible.

## Phase 10 acceptance criteria

- Successful deployment creates a follow-up job.
- The worker uses the correct business and deployment.
- The correct preview URL is included.
- Opt-out checks are enforced.
- The message send attempt is persisted.
- Failed or uncertain sends are handled safely.
- The business history records the result.

# 15. Phase 11 — Workflow Reliability and Recovery

**Objective:** Ensure the system can recover from crashes, duplicate jobs, provider failures, and restarts.

## 15.1 Transactional outbox

Implement an outbox dispatcher.

When an important state transition occurs:

1. Update the business/task record.
2. Insert an outbox event in the same SQLite transaction.
3. The dispatcher reads pending events.
4. It publishes the corresponding BullMQ job.
5. It marks the event as dispatched.

The dispatcher must be safe to restart.

## 15.2 Idempotency

Use persistent idempotency keys for critical operations.

Examples:

```text
outreach:{businessId}:{campaignId}
classification:{messageId}
research:{businessId}:{researchVersion}
development:{businessId}:{designVersion}
deployment:{businessId}:{generationVersion}
followup:{deploymentId}:{messageTemplateVersion}
```

These are conceptual examples. Define and enforce the actual key format consistently.

The same logical operation must not create duplicate side effects when a job is retried.

## 15.3 Execution reconciliation

On startup, inspect unfinished agent executions.

For each execution:

- Determine whether the associated process is still alive.
- Check whether a completion callback was received.
- Check whether the execution exceeded its timeout.
- Reconcile the execution state.
- Avoid starting a second execution while the original is still active.

Persist enough information to identify and manage local processes.

Process IDs alone may be insufficient after a machine restart or PID reuse. Where necessary, use process start metadata and execution-specific identifiers.

## 15.4 Failure categories

Use explicit failure categories:

- Provider unavailable.
- Invalid provider configuration.
- Agent process failed.
- Agent timeout.
- Missing completion callback.
- Invalid artifact.
- Invalid research data.
- Build failure.
- Deployment failure.
- WhatsApp send failure.
- Unknown sender.
- Human review required.

Failures must be visible and recoverable.

Do not convert every failure into an automatic retry.

External side effects require special handling before retrying.

## 15.5 Human review

Implement a basic review mechanism for:

- Ambiguous responses.
- Conflicting research.
- Missing critical business information.
- Invalid research packages.
- Failed development after the configured repair limit.
- Failed or uncertain deployment.
- Uncertain WhatsApp delivery.

A review decision must be persisted.

The application should provide a service or API for approving, rejecting, or requesting another attempt.

# 16. Phase 12 — Dashboard and Operational Controls

Implement the dashboard after the core pipeline is functional.

The dashboard should provide:

## Overview

- Imported businesses.
- Eligible businesses.
- Outreach messages sent.
- Incoming responses.
- Interested businesses.
- Research queue.
- Active research executions.
- Development queue.
- Active development executions.
- Deployments.
- Follow-ups.
- Failed tasks.

## Business detail

For each business, display:

- Business information.
- Current lifecycle status.
- Conversation history.
- Classification results.
- Research package.
- Sources and assets.
- Design specification.
- Generated website.
- Deployment URL.
- Execution history.
- Errors.
- Review decisions.

## Execution detail

Display:

- Execution ID.
- Agent role.
- Provider.
- Status.
- Start time.
- Duration.
- Progress.
- Standard output.
- Standard error.
- Completion result.
- Failure details.

## Operational controls

Allow authorized users to:

- Pause outreach.
- Resume outreach.
- Pause individual queues.
- Retry eligible failed tasks.
- Cancel active agent executions.
- Approve research.
- Approve development.
- Approve deployment.
- Review ambiguous messages.
- Suppress a recipient.

The dashboard must invoke backend services. It must not manipulate SQLite or Redis directly.

# 17. Required API Endpoints

The following is the initial API surface. Adjust names only when there is a clear reason and document the change.

## Health

```text
GET /health
```

## Imports

```text
POST /api/imports
GET  /api/imports
GET  /api/imports/:id
```

## Businesses

```text
GET   /api/businesses
GET   /api/businesses/:id
PATCH /api/businesses/:id
GET   /api/businesses/:id/history
```

## Outreach

```text
POST /api/businesses/:id/outreach
POST /api/outreach/pause
POST /api/outreach/resume
```

## Conversations

```text
GET /api/businesses/:id/conversation
GET /api/conversations/:id/messages
```

## Agent executions

```text
GET  /api/agent-executions
GET  /api/agent-executions/:id
POST /api/agent-executions/:id/complete
POST /api/agent-executions/:id/progress
POST /api/agent-executions/:id/failure
POST /api/agent-executions/:id/review
POST /api/agent-executions/:id/cancel
```

## Research

```text
POST /api/businesses/:id/research
GET  /api/businesses/:id/research
POST /api/businesses/:id/research/approve
```

## Development

```text
POST /api/businesses/:id/development
GET  /api/businesses/:id/development
POST /api/businesses/:id/development/approve
```

## Deployment

```text
POST /api/businesses/:id/deploy
GET  /api/businesses/:id/deployments
```

## Review

```text
GET  /api/reviews
POST /api/reviews/:id/approve
POST /api/reviews/:id/reject
POST /api/reviews/:id/retry
```

These endpoints must use authentication appropriate to the local application and must validate authorization. Agent callback endpoints require execution-scoped authentication.

# 18. Environment Configuration

Create `.env.example` with all supported settings.

At minimum:

```env
NODE_ENV=development
APP_MODE=simulation
PORT=3000

DATABASE_URL=./data/database.sqlite

REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=

# Direct AI providers
OPENROUTER_API_KEY=
OPENAI_API_KEY=

# Classification
CLASSIFICATION_PROVIDER=openrouter
CLASSIFICATION_MODEL=
CLASSIFICATION_BASE_URL=

# Research
RESEARCH_PROVIDER=opencode
RESEARCH_MODEL=
RESEARCH_EXECUTABLE=

# Pre-design
PREDESIGN_PROVIDER=opencode
PREDESIGN_MODEL=

# Development
DEVELOPMENT_PROVIDER=opencode
DEVELOPMENT_MODEL=
DEVELOPMENT_EXECUTABLE=

# Agent callback
AGENT_CALLBACK_BASE_URL=http://127.0.0.1:3000
AGENT_TOKEN_SECRET=

# Deployment
DEPLOYMENT_PROVIDER=vercel
VERCEL_TOKEN=
VERCEL_TEAM_ID=

# WhatsApp
WHATSAPP_PROVIDER=
```

Add all required provider-specific settings discovered during implementation.

Never commit `.env`.

Validate required configuration at application startup and provide actionable error messages. `APP_MODE=simulation` must select only simulated providers; `APP_MODE=production` must require the configured real providers. Never silently fall back between these modes.

Do not require credentials for providers that are not currently selected.

# 19. Required Automated Tests

The following tests are mandatory.

## Database and business lifecycle

- Business creation.
- Business lookup.
- Duplicate handling.
- Valid status transitions.
- Rejection of invalid status transitions.

## CSV

- Valid import.
- Invalid phone number.
- Missing required columns.
- Duplicate rows.
- Partial import failure.
- Reimport behavior.

## WhatsApp

- Incoming message normalization.
- Duplicate message event.
- Unknown sender.
- Outbound send success.
- Outbound send failure.
- Opt-out enforcement.
- Uncertain send handling.

## Classification

- Interested response.
- Rejection.
- Automated response.
- Ambiguous response.
- Request for more information.
- Opt-out.
- Invalid model output.
- Provider timeout.

## Agent orchestration

- Provider registry lookup.
- Unknown provider.
- Agent start.
- Progress callback.
- Completion callback.
- Duplicate completion callback.
- Invalid callback token.
- Wrong business ID.
- Wrong task ID.
- Invalid artifact path.
- Process exit without callback.
- Process timeout.
- Cancellation.
- Application restart reconciliation.

## Research and development

- Valid research package.
- Invalid research JSON.
- Missing source references.
- Missing required assets.
- Valid design specification.
- Successful website build.
- Failed website build.
- Development repair limit.

## Deployment and follow-up

- Successful deployment.
- Failed deployment.
- Missing preview URL.
- Duplicate deployment job.
- Follow-up after successful deployment.
- No follow-up after failed deployment.
- Opt-out blocks follow-up.

Use mocked providers for automated tests. Also provide a smaller set of integration tests against actual configured providers.

# 20. Required Local Development and Startup Experience

The implementation must provide a straightforward way to run the application locally.

Document the prerequisites:

- Supported Node.js version.
- Package manager.
- Redis installation and startup.
- Required AI provider credentials.
- Required WhatsApp provider configuration.
- Required deployment credentials.

Create a development startup guide:

`docs/implementation/LOCAL_SETUP.md`

The guide must include:

1. Installing dependencies.
2. Configuring environment variables.
3. Starting Redis.
4. Running database migrations.
5. Starting the API.
6. Starting individual workers.
7. Connecting the WhatsApp provider.
8. Verifying agent CLI availability.
9. Running tests.
10. Stopping the application safely.

Provide separate worker commands so the user can run research and development in different terminals.

For example:

```bash
npm run dev
npm run worker:outreach
npm run worker:classification
npm run worker:research
npm run worker:development
npm run worker:deployment
npm run worker:followup
```

Do not require all workers to run in the same process.

Also provide a convenient combined startup command if practical, but retain the ability to start and stop individual workers.

# 21. End-to-End Integration Test

The mandatory simulated end-to-end test must pass before real provider integrations begin. After the individual real-provider phases are complete, run a separate controlled integration test against the actual configured providers.

For simulation, use synthetic businesses and fixture data. Do not initialize real WhatsApp, call real model APIs, launch real external agents, or invoke Vercel. Do not send unsolicited messages to real businesses during automated tests.

The test must demonstrate:

```text
CSV Import
    |
    v
Business Created
    |
    v
Eligible Outreach Job
    |
    v
Simulated WhatsApp Message Recorded
    |
    v
Incoming Response Received
    |
    v
Classification Job
    |
    v
Interested Result
    |
    v
Research Job
    |
    v
Simulated Research Agent Starts
    |
    v
Research Agent Writes Artifacts
    |
    v
Completion Tool Calls Backend
    |
    v
Research Validated
    |
    v
Pre-design Job
    |
    v
Design Specification Created
    |
    v
Development Job
    |
    v
Simulated Development Agent Customizes Fixture Template
    |
    v
Build Validation
    |
    v
Development Completion Callback
    |
    v
Deployment Job
    |
    v
Simulated Deployment Result (No Vercel Call)
    |
    v
Preview URL Saved
    |
    v
Follow-up Job
    |
    v
Simulated WhatsApp Preview Message Recorded
```

The simulated test must verify that every stage creates the correct persistent records and triggers the next stage exactly once. It must exercise the actual application workflow while substituting only provider boundaries.

Run a second, smaller integration suite for real configured providers. Keep its results separate from simulation results. A simulated provider must never be treated as a substitute for a missing real integration, and never report a simulated deployment or WhatsApp send as a real successful operation.

# 22. Implementation Order and Task Checklist

Implement in this exact dependency order unless the repository assessment identifies a concrete reason to adjust it.

## Stage A — Foundation

- [ ] Inspect repository.
- [ ] Write repository assessment.
- [ ] Set up or adapt TypeScript and Express.
- [ ] Configure environment validation.
- [ ] Configure SQLite and Drizzle.
- [ ] Create initial migrations.
- [ ] Create repositories.
- [ ] Configure Redis.
- [ ] Configure BullMQ.
- [ ] Implement queue definitions.
- [ ] Implement worker startup.
- [ ] Implement structured logging.
- [ ] Implement health endpoint.

**Gate:** Application, database, Redis, and test queue work.

## Stage B — Business data

- [ ] Implement CSV import.
- [ ] Implement phone normalization.
- [ ] Implement duplicate detection.
- [ ] Implement business lifecycle service.
- [ ] Implement business API.
- [ ] Implement isolated workspaces.
- [ ] Implement business history.

**Gate:** CSV can reliably create business records.

## Stage C — Simulated end-to-end pipeline (mandatory)

- [ ] Define and validate explicit simulation/production application modes.
- [ ] Ensure simulated providers implement the same contracts as production providers.
- [ ] Implement simulated WhatsApp provider.
- [ ] Implement deterministic simulated direct-AI classification provider.
- [ ] Implement simulated external-agent execution provider.
- [ ] Implement fixture research and pre-design outputs.
- [ ] Implement simulated development/build behavior in an isolated workspace.
- [ ] Implement simulated deployment provider.
- [ ] Implement simulated follow-up recording.
- [ ] Run the complete workflow through real application services, outbox, queues, workers, and callback handlers.
- [ ] Test classification branches, opt-out, human review, invalid artifacts, build/deployment failures, retries, duplicate events, cancellation, timeout, and restart recovery.
- [ ] Verify simulated activity is visibly marked and cannot cause real external side effects.
- [ ] Document the simulation scenarios and results.

**Gate:** The complete pipeline works with simulated providers and all critical state transitions and failure paths are verified. Do not integrate real external providers before this gate passes.

## Stage D — Real WhatsApp integration

- [ ] Inspect existing WhatsApp integration.
- [ ] Implement WhatsApp provider contract if not already completed for simulation.
- [ ] Implement selected real provider adapter.
- [ ] Implement incoming message handling.
- [ ] Implement conversation persistence.
- [ ] Implement outreach templates.
- [ ] Implement outreach queue and worker.
- [ ] Implement send-attempt persistence.
- [ ] Implement opt-out and suppression.
- [ ] Implement outbound retry and reconciliation.
- [ ] Run controlled integration tests with an authorized test recipient.

**Gate:** Eligible test outreach and incoming replies work through the real selected provider. No bulk campaign is required to pass this gate.

## Stage E — Real direct-AI classification

- [ ] Implement direct AI provider contract if not already completed for simulation.
- [ ] Implement OpenAI-compatible provider.
- [ ] Configure OpenRouter.
- [ ] Configure OpenAI.
- [ ] Implement classification schema.
- [ ] Implement classification service.
- [ ] Implement classification worker.
- [ ] Implement deterministic workflow rules.
- [ ] Implement human-review state.
- [ ] Run controlled tests against the selected real model provider.

**Gate:** Incoming replies are classified and correctly routed using the configured real API provider.

## Stage F — Real external-agent execution

- [ ] Implement generic agent contracts if not already completed for simulation.
- [ ] Implement provider registry.
- [ ] Implement execution manager.
- [ ] Implement persistent execution records.
- [ ] Implement process supervisor.
- [ ] Implement CLI provider interface.
- [ ] Implement OpenCode adapter.
- [ ] Implement progress reporting.
- [ ] Implement completion reporting.
- [ ] Implement failure reporting.
- [ ] Implement MCP tool server.
- [ ] Implement HTTP callback fallback.
- [ ] Implement authentication and execution scoping.
- [ ] Implement timeout and cancellation.
- [ ] Implement execution reconciliation.
- [ ] Implement agent execution tests.
- [ ] Run a controlled real-agent task in a disposable workspace.

**Gate:** A real external agent can complete a task and trigger the next job through the backend.

## Stage G — Real business research

- [ ] Implement research task service.
- [ ] Implement research worker.
- [ ] Implement research prompt.
- [ ] Implement research output schema.
- [ ] Implement source tracking.
- [ ] Implement asset storage.
- [ ] Implement artifact validation.
- [ ] Implement research review.
- [ ] Run a controlled research task and verify its sources and artifacts.

**Gate:** Research agent produces a valid business research package.

## Stage H — Website generation

- [ ] Implement template registry.
- [ ] Implement pre-design task.
- [ ] Implement design output schema.
- [ ] Implement pre-design worker.
- [ ] Implement development worker.
- [ ] Implement isolated website workspace.
- [ ] Implement development prompt.
- [ ] Implement build validation.
- [ ] Implement bounded repair workflow.
- [ ] Implement development review.
- [ ] Run a controlled generation task using an approved template.

**Gate:** Coding agent creates a working personalized website from a template.

## Stage I — Real deployment and follow-up

- [ ] Implement deployment provider contract if not already completed for simulation.
- [ ] Implement Vercel adapter.
- [ ] Implement deployment worker.
- [ ] Implement deployment persistence.
- [ ] Implement preview URL validation.
- [ ] Implement follow-up worker.
- [ ] Implement WhatsApp preview message.
- [ ] Implement duplicate-send protection.
- [ ] Run controlled preview deployment and follow-up tests with authorized configuration.

**Gate:** A validated website deploys and its preview URL reaches an eligible test recipient through the real providers.

## Stage J — Reliability and interface

- [ ] Implement transactional outbox.
- [ ] Implement idempotency across all stages.
- [ ] Implement restart recovery.
- [ ] Implement queue monitoring.
- [ ] Implement execution monitoring.
- [ ] Implement review controls.
- [ ] Implement retry controls.
- [ ] Implement dashboard.
- [ ] Write local setup documentation.
- [ ] Run the full simulated end-to-end regression test.
- [ ] Run the controlled real-provider integration tests.

**Gate:** The complete workflow can be operated, monitored, and recovered locally. Simulation and real-provider test results are reported separately.

# 23. Definition of Done

The project is not considered complete simply because the API starts or the agents can be launched.

The implementation is complete when:

1. The mandatory simulated end-to-end pipeline passes using the real application workflow and contract-compatible simulated providers, without causing external side effects.
2. Simulation results are clearly distinguished from real provider operations, and production mode cannot silently fall back to simulated providers.
5. A CSV can be imported into the application.
2. Businesses are stored persistently.
5. Eligible businesses can enter the outreach queue.
6. WhatsApp messages can be sent and incoming responses received through the selected adapter.
7. Incoming responses are classified using the configured direct AI provider.
8. Interested businesses enter the research queue.
9. A configurable external agent can be launched automatically.
10. The agent can access only its assigned workspace and tools.
11. The agent can report progress and completion to the backend.
12. The backend validates the research package.
13. The pre-design stage produces a structured design specification.
14. The development agent customizes the selected template.
15. The backend validates the website build.
16. The deployment worker deploys the website.
17. The deployment URL is persisted.
18. The follow-up worker sends the preview URL when permitted.
19. Failed operations are recorded and recoverable.
20. Duplicate callbacks and retried jobs do not cause uncontrolled duplicate side effects.
21. Research and development providers can be changed independently.
22. The application can recover its operational state after a restart.
23. The full workflow is covered by automated tests and a documented integration test.

# 24. Final Instructions

The most important implementation requirement is modularity at the correct boundaries.

The application must not be built around OpenCode. OpenCode is simply one possible execution provider.

The application must not be built around OpenRouter. OpenRouter is simply one possible direct model provider.

The application must not be built around a particular WhatsApp library. That library is simply one possible messaging provider.

The application must not be built around Vercel. Vercel is simply one possible deployment provider.

The implementation must preserve these boundaries:

```text
Business Workflow
       |
       v
Application Services
       |
       v
Queue Workers
       |
       v
Provider Interfaces
       |
       +-------------------+
       |         |         |
       v         v         v
    OpenCode  OpenHands  Custom Agent

       Direct AI Providers
       |
       +-------------------+
       |                   |
       v                   v
   OpenRouter            OpenAI

       WhatsApp Providers
       |
       +-------------------+
       |                   |
       v                   v
   Existing Library   Official API

       Deployment Providers
       |
       +-------------------+
       |                   |
       v                   v
     Vercel             Other Provider
```

A provider should be replaceable by implementing its contract and registering it. Replacing a provider must not require rewriting the business lifecycle, queue workers, or downstream workflow.

**Do not sacrifice a working, testable implementation for architectural complexity. Build the smallest complete vertical slice first, preserve the interfaces needed for replacement, and expand the pipeline one verified stage at a time.**