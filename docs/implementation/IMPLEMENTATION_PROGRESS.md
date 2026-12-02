# Implementation Progress

**Last updated:** 2026-12-01
**Current phase:** Phase 10 — WhatsApp Follow-up — ✅ **complete** (deployment-backed preview and nudge)
**Next phase:** Phase 11 — Workflow Reliability and Recovery

---

## Phase status

| Phase | Status |
|---|---|
| §3 Repository assessment | ✅ complete |
| Phase 1 — Application Foundation | ✅ complete |
| Phase 2 — CSV Import and Business Management | ✅ complete |
| Phase 3 — Simulated end-to-end pipeline | ✅ complete |
| Phase 4 — WhatsApp provider and outreach | ✅ adapter complete; number linked |
| Phase 5 — Direct AI provider and classification | ✅ complete |
| Phase 6 — External agent execution infrastructure | ✅ attended Windows path (`freebuff-gui`) live-verified; headless CLI remains blocked |
| Phase 7 — Business research workflow | ✅ complete |
| Phase 8 — Pre-design and website generation | ✅ complete (template-based; live agent run pending) |
| Phase 9 — Deployment | ✅ complete; live preview deployment verified (private template, public URL, correct bytes) |
| Phase 10 — WhatsApp Follow-up | ✅ complete in simulation; no real recipient has received a preview yet |
| Phase 11+ | ⬜ not started |

---

## Completed tasks

### §3 Assessment
- `docs/implementation/REPOSITORY_ASSESSMENT.md` written. Repository confirmed
  greenfield: one specification file, no code.

### Phase 1 — Application Foundation

**Project setup**
- `package.json` (ESM, Node ≥ 20), `tsconfig.json` (strict, NodeNext),
  `tsconfig.build.json`, `.gitignore`, `.env.example`.

**Configuration**
- `src/config/env.ts` — Zod-validated, frozen, single reader of `process.env`.
- `src/config/queues.ts` — six queue names, per-queue concurrency.

**Application**
- `src/app.ts` — Express factory, constructible without a listener.
- `src/server.ts` — composition root, migrations on boot, graceful shutdown.
- `src/api/health.router.ts` — `GET /health`, no secrets.
- `src/middleware/error-handler.ts`, `src/middleware/validate.ts`.
- `src/utils/logger.ts`, `src/utils/id.ts`.

**Database**
- `src/database/client.ts` — WAL, `foreign_keys=ON`, busy timeout.
- `src/database/schema/index.ts` — 13 tables.
- `src/database/migrations/0000_tidy_nighthawk.sql`.
- `src/database/migrate.ts` — idempotent migrator + CLI entry.

**Domain and services**
- `src/domain/lifecycle.ts` — business + pipeline-run state machines.
- `src/domain/task.ts` — task contract, idempotency keys, claim predicate.
- `src/services/business-lifecycle.service.ts` — the only status write path.

**Queue**
- `src/queues/contracts.ts` — `QueueDriver` interface.
- `src/queues/drivers/sqlite.driver.ts` — durable queue over `tasks`:
  idempotent enqueue, atomic claim via `UPDATE … RETURNING`, lease + heartbeat,
  exponential backoff, dead-lettering, dependency gating, lease reaping.
- `src/queues/index.ts` — `QUEUE_DRIVER=sqlite|bullmq` factory.
- `workers/_shared.ts` — polling worker loop; injectable db/driver for tests.

### Phase 2 — CSV Import and Business Management

**Phone normalisation** (`src/domain/phone.ts`)
- E.164 output. Default region Nigeria (+234); explicit international numbers
  preserved. Every rejection carries a machine-readable reason.

**Contact normalisation** (`src/domain/contact.ts`)
- Name, email, website, and free-text normalisers shared by the importer and the
  business API. Present-but-wrong values are rejected, never silently coerced.

**CSV import** (`src/services/import/`)
- `csv.ts` — RFC 4180 parsing via `csv-parse`; row numbers are real file lines.
- `columns.ts` — header normalisation, alias resolution, per-request overrides,
  ambiguity warnings.
- `row-validator.ts` — independent per-row validation collecting every error.
- `import.service.ts` — orchestration, deterministic dedupe, per-row reporting,
  dry-run preview, `business.imported` event per created business.

**Repositories**
- `src/database/repositories/import.repository.ts` — `pending` record written
  before rows are processed; full report persisted.
- `src/database/repositories/event.repository.ts` — business history read model.
- `BusinessRepository.createWithEvent()` — business + first history event in one
  transaction.

**Workspaces** (`src/services/workspace.service.ts`)
- `data/businesses/{id}/{research,assets,design,website,logs}`.
- Path derived from the generated id, guarded by an id-format check. `remove()`
  cleans up after a failed insert.

**API**
- `POST /api/imports`, `GET /api/imports`, `GET /api/imports/:id`.
- `GET /api/businesses` (filter by status, category, import; paginated).
- `GET /api/businesses/:id`, `PATCH /api/businesses/:id`,
  `GET /api/businesses/:id/history`.

**Documentation**
- `docs/design/IMPORT_RULES.md` — phone rules, dedupe identity, row outcomes.

### Phase 3 — Simulated End-to-End Pipeline

**Simulation boundary** (`src/providers/`)
- `contracts.ts` — `ProviderBundle` and the four provider interfaces the real
  adapters will implement.
- `registry.ts` — `createProviders()` is the only provider selection point.
  Simulation builds and validates a simulated bundle; `APP_MODE=production`
  without real adapters throws `ConfigError` at boot; a mode mismatch throws
  `ProviderModeMismatchError`. No workflow service branches on mode.
- `simulation/simulated-whatsapp.provider.ts` — records outbound sends, accepts
  injected inbound replies through the normal path, dedupes on provider message
  id.
- `simulation/simulated-classifier.provider.ts` — deterministic fixture rules for
  interested, automated, not interested, ambiguous, opt-out, requesting
  information, requesting a call, follow-up later.
- `simulation/simulated-agent.runner.ts` — start/progress/complete, plus
  timeout, cancel, crash, and no-callback scenarios.
- `simulation/simulated-deployment.provider.ts` — `*.invalid` preview URLs only;
  never calls Vercel.
- `simulation/fixtures.ts` — deterministic research, design, and website files,
  including invalid and missing variants.

**Domain and utils**
- `src/domain/artifacts.ts` — research, design, and build-report schemas with
  provenance rules.
- `src/domain/execution.ts` — execution states and outcome mapping.
- `src/utils/hash.ts`, `src/utils/paths.ts` — callback-token hashing and safe
  path joins inside a workspace.

**Repositories**
- conversation, message, send-attempt, task, pipeline-run, agent-execution,
  deployment, and outbox repositories; `EventRepository.record()`.

**Services**
- `outbox.service.ts` — durable publication, immediate flush, retry of failed rows.
- `message-dispatch.service.ts` — the single outbound path: suppression, attempt
  counting, per-attempt provider idempotency key, `sent` / `failed` / `uncertain`
  / `blocked` / `already_sent`, reconcile. A retry of a send that already
  succeeded returns `already_sent` even though the business has moved on.
- `outreach.service.ts`, `followup.service.ts`, `inbound.service.ts`,
  `classification.service.ts`.
- `pipeline.service.ts` — stage advancement, per-stage retries, deployment
  completion, preview and follow-up scheduling.
- `agent-execution.service.ts` — token auth (wrong token → `401`), progress,
  completion, timeout, cancellation, stale-execution reaping.
- `stage-completion.service.ts` + `artifacts/validator.ts` — on-disk validation
  before any stage advances; an agent's own success claim is never trusted.
- `deployment.service.ts` — simulated deployment records and preview URLs.
- `context.ts` — `createServiceContext()`, the single composition root shared by
  the HTTP app and every worker.
- `background.ts` — outbox flush (2 s) and stale-execution reaper (60 s).

**Workers**
- `workers/processors.ts` — `createProcessor()` maps each task type to its
  service; `runAgentStage()` drives agent stages.
- The six `workers/*.worker.ts` entry points now run real processors through
  `startWorker` instead of throwing.

**Schema** — 14 tables, migrations `0000`–`0003`
- `pipeline_runs` added; `messages` gains `task_id`, `outbound_kind`,
  `classification`, `classification_confidence`, `classified_at`;
  `businesses.follow_up_due_at`; `simulated` + `scenario` markers on
  conversations, messages, send attempts, agent executions, pipeline runs, and
  deployments.

**API**
- `POST /api/businesses/:id/outreach`, `POST /api/businesses/:id/opt-out`.
- `GET /api/businesses/:id/conversation`, `GET /api/conversations/:id/messages`,
  `GET /api/businesses/:id/tasks`, `GET /api/businesses/:id/deployments`.
- `POST /api/simulation/inbound`, `GET /api/simulation/status`,
  `GET /api/messages/unmatched`.
- `POST /api/agent-executions/:id/{progress,complete,failure,cancel}` (Bearer
  token), `GET /api/agent-executions`, `GET /api/agent-executions/:id`.
- `GET /api/pipeline-runs/:id`, `GET /api/businesses/:id/pipeline`,
  `POST /api/pipeline-runs/:id/cancel`.

**Documentation**
- `docs/design/SIMULATION.md` — boundary, providers, scenarios, observability,
  limits.

### Phase 4 — WhatsApp Provider and Outreach

**Decision** — `docs/design/WHATSAPP_TRANSPORT.md`
- Cloud API cannot send the existing free-form outreach text as a first message
  (approved templates only outside the 24-hour window) and needs a public
  webhook, which a local-first SQLite app does not have.
- Chosen: **Baileys 7.0.0-rc14** (pinned) on a **dedicated** number, with the ban
  risk accepted in writing.

**Adapter** (`src/providers/whatsapp/`)
- `baileys.provider.ts` — `BaileysWhatsAppProvider implements MessagingProvider`:
  `connect`, `waitUntilConnected`, `sendMessage`, `queryMessage`, `onMessage`,
  `getConnectionStatus`, `close`. Baileys types stop inside this file; the real
  socket is created lazily so tests never load the library.
- `normalize.ts` — E.164 ↔ user JID, text extraction, and a reason for every
  ignored inbound message (`from_me`, `group`, `broadcast`, `no_text`,
  `no_sender`).
- `rate-limit.ts` — `SendRateLimiter`: global token bucket plus a per-recipient
  cooldown measured from the last *successful* send.
- `index.ts` — `createBaileysProvider(env)`; construction opens nothing.

**Honest outcomes**
- `sent` only when WhatsApp returned a message id.
- `failed` only for a definite refusal (client-error status) or a local
  precondition (invalid recipient, not connected, rate limited).
- `uncertain` for timeouts and network errors, with a `wa_…` correlation id that
  is resolved to the real id if the send completes late. Reconciliation never
  re-sends.
- `queryMessage()` is a local cache plus delivery receipts; WhatsApp offers no
  server-side delivery lookup.

**Wiring**
- `src/providers/production.ts` — `createProductionProviders()` assembles the
  production bundle and **names every missing adapter** instead of falling back.
- `src/server.ts` — selects simulation or the Baileys adapter from `APP_MODE` and
  `WHATSAPP_PROVIDER`.
- `src/config/env.ts` — `WHATSAPP_PROVIDER`, `WHATSAPP_AUTH_DIR`,
  `WHATSAPP_PAIRING_NUMBER`, `WHATSAPP_DEVICE_NAME`,
  `WHATSAPP_SENDS_PER_MINUTE`, `WHATSAPP_RECIPIENT_COOLDOWN_MS`,
  `WHATSAPP_SEND_TIMEOUT_MS`; every one defaulted, so simulation stays the default.

**Operator CLI** (`scripts/whatsapp.ts`)
- `npm run whatsapp:link` — link the device (QR payload or pairing code) and
  print inbound replies.
- `npm run whatsapp:status` — connection state.
- `npm run whatsapp:send -- --to=+234… --text="…"` — one controlled send.

### Phase 5 — Direct AI Provider Infrastructure and Classification

**Contracts** (`src/providers/ai/contracts.ts`)
- `AIProviderConfig` (provider, model, base URL, API-key env name, timeout, retries),
  `StructuredAIRequest<T>`, `StructuredAIResult<T>` with usage, `AIProviderError`
  with a stable code and a `retryable` flag, and the generic `DirectAIProvider`.
- `FetchLike` is a narrow injected HTTP surface, so the adapter is tested without
  a network call.

**OpenAI-compatible adapter** (`openai-compatible.provider.ts`)
- One adapter for OpenAI and OpenRouter (`POST {baseURL}/chat/completions`).
- `response_format: { type: 'json_object' }` rather than strict `json_schema`,
  because OpenRouter proxies models that do not support strict mode; the Zod
  validator is the authoritative gate either way.
- JSON mode degrades instead of failing: if an endpoint rejects the request with
  a 400/422 that names `response_format`, the adapter resends once without it and
  remembers the capability for the rest of the process (D-51). Several free
  OpenRouter endpoints, including `nvidia/nemotron-3-ultra-550b-a55b:free`,
  advertise only `temperature` and `max_tokens`.
- Retries 429 and 5xx with exponential backoff and honours `Retry-After`;
  retries timeouts. Does **not** retry auth failures, unparseable content, or
  schema-invalid output (the prompt did not change).
- Strips markdown fences around JSON; handles string or array message content.
- Timeout via `AbortController`; a timeout is retryable and never becomes a
  guessed category.

**Classification adapter** (`classification.provider.ts`, `classification.schema.ts`)
- `DirectClassificationProvider implements ClassificationProvider`; the model
  returns `{ category, confidence, reasoning, extractedIntent?, requiresHumanReview }`,
  validated against the nine documented categories.
- Prompt distinguishes automated acknowledgements, genuine interest, rejection,
  information/call requests, later follow-ups, opt-outs, and ambiguity. A short
  "Okay" is explicitly **not** interest.
- `ClassificationService` now passes business context and the last 20 turns
  (excluding the message being classified) to the provider.
- Workflow remains deterministic: the lifecycle table decides what a category
  means; a model can never trigger an operation.

**Configuration** (`src/providers/ai/config.ts`)
- `CLASSIFICATION_PROVIDER` selects `openrouter` / `openai`; an unknown name
  requires an explicit base URL and model. Defaults: `openai/gpt-4o-mini` on
  OpenRouter, `gpt-4o-mini` on OpenAI.
- `CLASSIFICATION_TIMEOUT_MS` (default 60 000) and
  `CLASSIFICATION_MAX_RETRIES` (default 2) added to the validated env schema.
- A missing key is a `ConfigError` at boot, not a failed reply later.

**Wiring** (`src/server.ts`)
- `createProductionProviders({ messaging, classification })` — the missing list
  now names only the agent runner and deployment adapter.

**Live check** (`scripts/ai-check.ts`, `npm run ai:check`)
- Runs the real classifier once against the configured key and model and prints
  category, confidence, latency, and the model's reasoning. Exits 1 when AI is
  unconfigured or the call fails, so it can gate a deploy. The key is never
  printed.

**Tests** (`tests/providers/ai-classifier.test.ts`, 13)
- Structured success + prompt/context assertions, 429 retry with `Retry-After`,
  auth no-retry, unparseable content, unknown category, timeout + retry,
  low-confidence ambiguous, JSON-mode rejection fallback (and the unrelated-400
  case that must still fail), and OpenRouter/OpenAI/custom config resolution.
- `tests/services/workflow.classification.test.ts` still passes unchanged.

**Documentation** — `docs/design/AI_PROVIDERS.md`.

### Phase 6 — External Agent Execution Infrastructure

**Scope actually built** — the provider layer of plan §10: roles, registry,
process supervision, and the Freebuff CLI adapter. Persistence, token auth, the
progress/complete/failure/cancel routes, the reaper, and per-role workers came
from Phase 3 and are unchanged.

**Roles and configuration** (`src/providers/agents/config.ts`)
- `research`, `design`, `development` are logical roles, independent of the
  provider that runs them.
- `AGENT_PROVIDER`, `FREEBUFF_EXECUTABLE`, `AGENT_TIMEOUT_MS` added to the
  validated env schema; per-role models come from `RESEARCH_MODEL`,
  `PREDESIGN_MODEL`, `DEVELOPMENT_MODEL`.
- `AGENT_PROVIDER` unset means no agent provider, so production still refuses to
  boot rather than starting with a runner that cannot execute.

**Registry** (`src/providers/agents/registry.ts`)
- `AgentProviderRegistry.register(name, factory)` / `create(name, config)`.
- An unknown provider throws `ConfigError` listing the registered names; it never
  falls back.
- `createAgentRunner(env)` is the single selection point; adding a provider is
  one `register()` call and no caller changes.

**Process supervisor** (`src/providers/agents/supervisor.ts`)
- `spawn` with argument arrays only, allow-listed environment, bounded
  stdout/stderr tails, line callbacks, exit code and signal recorded as data,
  timeout termination, explicit cancellation.
- On Windows the npm `.cmd` shim is run through `cmd /d /s /c` with a hand-quoted
  command line: `/s` strips the outer quote pair, so an unquoted path containing
a space fails. Nothing user-authored reaches that command line.
- `resolveExecutable` prefers `PATHEXT` candidates, so `freebuff.cmd` wins over
the extension-less POSIX shell script npm also installs.

**Freebuff adapter** (`src/providers/agents/freebuff.runner.ts`)
- Capability probe (`--version`, `--help`) run once and cached, reporting the
  resolved executable, version, and prompt interface (`flag` / `positional` /
  `none`).
- Writes `.freebuff-task.md` with the execution id, role, instructions and
  context, then starts `freebuff --cwd <dir> --trust-agents <prompt>`.
- Maps timeout to `timeout`, cancellation to `cancelled`, non-zero exit to
  `process_failed`, and a clean exit to a **completion candidate** that the
  artifact validator still checks.
- A cancellation that arrives during the probe is remembered and applied when
  the process exists.
- Refuses to start when the CLI has no headless prompt interface, naming the
  executable and version instead of spawning a TUI.

**Freebuff GUI adapter** (`src/providers/agents/freebuff-gui.runner.ts`)
- `AGENT_PROVIDER=freebuff-gui` runs the TUI through the Munim desktop-automation
  MCP server; it is a separate provider, not a fallback from `freebuff`.
- Launches the console with `Start-Process` (a detached spawn from a windowless
  parent does not create a visible console) and drives it with `get_app_state` →
  click `Document "Text Area"` → `type_text` (with `element_id`) → `Return`.
- `AGENT_GUI_SETTLE_MS` (30 s) lets the splash/fingerprint/ad screens finish,
  then the prompt is retyped every `AGENT_GUI_RETRY_MS` (20 s). Submission is
  only accepted once Freebuff writes a user message containing the execution
  marker; a retry clears the box with `press_key { key: 'a', modifiers: ['ctrl'] }`
  + `Delete` (`key: 'ctrl+a'` is invalid and types the literal text).
- Completion comes from Freebuff's own store: the launch-created chat directory,
  `chat-messages.json` (`isComplete`) and `log.jsonl` (`"Main prompt finished"`).
  A finished turn is still only a completion candidate for the validator.
- Cleanup kills the console tree and any `freebuff-live-<pid>.json` instance the
  launch created, because Freebuff can outlive its console as a headless daemon.
- Live verification 2026-12-01: a trivial task returned `READY` end to end and
  left no process or window behind; the stored prompt was exact (one marker, no
  stray input).

**Wiring** (`src/server.ts`) — `createProductionProviders({ messaging,
classification, agentRunner })`; the missing-adapter hint now reads
"set AGENT_PROVIDER=freebuff".

**Tests** (`tests/providers/agents/`, 33) - supervisor: line capture, non-zero
  exit as data, timeout kill, cancellation, missing executable. Adapter: prompt
  interface detection, probe, refusal to spawn an interactive-only CLI, task-file
  contents and argv, timeout/exit-code/cancel mapping, registry selection,
  unknown provider, and adding a provider.

**Documentation** — `docs/design/AGENT_PROVIDERS.md`.

### Phase 7 — Business Research Workflow

**Scope built** — plan §11: a real research prompt, the research artifact contract, structured persistence, and the completion rules that decide whether research advances, parks for a human, or fails.

**Prompt** (`src/modules/research/prompts/research.prompt.ts`)
- Reusable, provider-independent instructions: investigation checklist, source/claims rules, artifact paths, the package shape, verification statuses, no-fabrication rules, and both review paths.
- The processor renders it for the `research` role with the imported facts; design and development keep their injected instructions.
- Callback credentials are not baked into the prompt (they only exist after the execution is created). `renderTaskFile` appends a `## Callback` block with the execution id, base URL, scoped token, and the progress/review/complete endpoints.

**Artifact contract** (`src/domain/artifacts.ts`, `src/services/artifacts/validator.ts`)
- `research/research-package.json` now includes `contact`, `services`, top-level `website`, `brand.confidence` / `brand.logoAssetPath`, `management`, `socialProfiles`, and `verification { status, missingInformation }`.
- Sources carry `sourceType`, `claimsSupported` (at least one), `notes`, `retrievedAt`, and `verificationStatus`.
- `research/notes.md` is required; missing or very short notes reject the artifact.
- Asset and logo paths are checked on disk.
- The validator returns `criticalGaps` (missing category/location, or the package marked partial) instead of letting an incomplete package advance.

**Advance, park, or fail**

| Outcome | Pipeline | Execution | Persisted research |
|---|---|---|---|
| Valid and complete | design task enqueued | `completed` | `research_packages.status = complete` |
| Valid but partial, or an explicit review request | `research_review`, no task enqueued | `awaiting_review` | `status = partial` + missing information |
| Invalid JSON/schema/assets/notes | stage failure → retry or fail | `failed` | nothing persisted |

- File fallback: an agent without HTTP writes `research/review-request.json` (`{ reason, missingInformation }`). An unparseable file still parks the stage; a lost review request is never silently dropped.
- Operator surface: `POST /api/pipeline-runs/:id/review` with `{ decision: 'approve' | 'reject', note? }`, `GET /api/businesses/:id/research`, and the run detail now includes `research`.
- Approving enqueues design with the parked package; rejecting fails the run and moves the business to `human_review`.
- Human review is supported for research only in this phase; a design/development caller gets a 409 naming the role.

**Agent-initiated review** — `POST /api/agent-executions/:id/review` uses the same execution-scoped Bearer token as progress/complete. It sets the execution to `awaiting_review` and parks `research_review` immediately, without waiting for a package that may never arrive.

**Persistence** — new `research_packages` table (one row per pipeline run, upserted on duplicate completion callbacks) storing the validated package, gaps, artifact/notes paths, provider, and simulation flag. Migration `0004_cultured_cyclops.sql`.

**Queue leases** — research, development, and deployment workers use a 15-minute lease (the runner timeout is 5 minutes). The default 120 s lease would be reaped mid-agent and start a second execution for the same stage.

**Tests** — 16 new: prompt/task-file contract (3), workflow parking, approval, rejection, and file fallback (4), review API with token auth and approve/reject routes (4), artifact validation for notes, logo paths, and critical gaps (5). The happy path additionally asserts the package is persisted as complete.

**Documentation** — `docs/design/RESEARCH_WORKFLOW.md`.

---

### Phase 8 — Pre-Design and Website Generation

**Scope built** — plan §12, using the operator-provided template at
`site-template/template`. The development task is deliberately narrow: apply the
business name, the pipeline's WhatsApp number, and the assets research extracted
(logo, optional founder photograph). Nothing else in the template is redesigned.

**Template registry** (`src/modules/website/templates.ts`)
- `dental-static` declares its id, supported categories, framework, source
directory, entry point, required substitutions, build/validation commands,
version, allowed remote hosts, and the template's original identity.
- `selectTemplate(category)` is deterministic; an unknown category falls back to
the single registered template. The pipeline, the processors, the completion
service, and the deployment service all select through the same function.

**Customizer** (`src/modules/website/customizer.ts`)
- Copies the template into the business workspace, then performs only the agreed
substitutions: full brand name and wordmark, WhatsApp/tel links and displayed
number, absolute URLs pointing at the template's old deployment, the logo, and
(optionally) a founder photograph with the researched name and role.
- A missing research logo produces a neutral monogram; the template business's
logo is never left in place.
- The template directory is never modified.

**Prompts** (`src/modules/website/prompts/`)
- `renderDesignInstructions` produces `design/design-package.json` from the
validated research package and lists only the logo and founder assets.
- `renderDevelopmentInstructions` states the copy rule, the exact substitutions,
the forbidden template identity, the allowed CDN hosts, and the build-report
contract.

**Independent validation** (`src/services/artifacts/validator.ts`)
- The development check now takes expectations from the business row and the
template registry — business name, phone number, allowed remote hosts, and
forbidden template identity — and never trusts the build report's claims.
- Remote references are allowed only for hosts the template itself declares;
a business-content remote asset is still a hard failure.
- The deployment service repeats the same validation, so deployment cannot
advance on a build the earlier stage would have rejected.

**Research asset scope** — the research prompt now asks for exactly two asset
kinds, `logo` and `founder` (under `assets/logo/` and `assets/management/`), and
tells the agent not to download facility or stock imagery.

**Template fix** — `site-template/template/index.html` had a malformed
preconnect URL (`https://fonts.googleapisbo`); corrected to
`https://fonts.googleapis.com`, which the validator would otherwise reject.

---

## Acceptance criteria

### Phase 2

| Criterion | Status |
|---|---|
| CSV files can be uploaded | ✅ multipart, 10 MB cap, type-checked |
| Valid rows create business records | ✅ verified live and in tests |
| Invalid rows are reported | ✅ every error per row, with the raw value echoed |
| Duplicate handling is deterministic | ✅ phone + normalised name; documented |
| Business records can be viewed and updated | ✅ list/get/patch, filters |
| Every business receives an isolated workspace | ✅ verified on disk |
| Reimporting the same CSV does not create duplicates | ✅ verified live: 0 created, 4 duplicates |

### Phase 3

| Criterion | Status |
|---|---|
| Every simulated provider implements the production contract | ✅ one `ProviderBundle` interface for both modes |
| Simulation cannot invoke real WhatsApp, AI, agent, or deployment services | ✅ simulated-only registry; no real adapter exists yet |
| Production cannot silently use simulated providers | ✅ `APP_MODE=production` with no adapters throws `ConfigError` at boot |
| The happy path runs through the real services and queues | ✅ `tests/services/workflow.happy.test.ts` walks the §8.3 sequence over the real SQLite queue and validators |
| Every stage advances exactly once | ✅ guarded advancement + duplicate-callback test |
| Non-happy paths block or route work correctly | ✅ `workflow.classification` + `workflow.pipeline-failures` |
| Duplicate events, retries, callbacks, cancellation, timeout, restart recovery | ✅ `workflow.resilience` + `workflow.pipeline-failures` |
| Simulated records are visibly and persistently marked | ✅ `simulated` + `scenario` columns; `simulated: true` in API responses |
| No real message sent, no real website deployed | ✅ `*.invalid` preview URLs; no network provider clients in simulation |

**Gate:** passed — the complete workflow is demonstrably functional with
simulated providers.

### Phase 4

| Criterion | Status |
|---|---|
| WhatsApp connects through the selected adapter | ✅ live socket reached WhatsApp and delivered a QR to the adapter callback; **not yet linked to a handset** |
| Outbound messages can be sent to an eligible test recipient | ⬜ adapter implements it and tests cover `sent` / `failed` / `uncertain`; no real send performed (needs the operator to pair the number) |
| Incoming messages are persisted | 🟡 normalisation tested; persistence path is the existing `InboundService` but is not reachable until production mode boots |
| Duplicate incoming events are handled safely | ✅ Phase 3 dedupe by provider message id, unchanged |
| Unknown senders are retained for review | ✅ `GET /api/messages/unmatched` (Phase 3) |
| Opt-outs prevent subsequent automated outreach | ✅ Phase 3 suppression; new adapter sends through the same dispatch path |
| Provider-specific code is isolated from business logic | ✅ only `src/providers/whatsapp/` imports Baileys |

**Gate:** met for the adapter. The device is now linked (QR flow) and the
inbound listener runs; the live workflow still needs Phases 6–7 before
`APP_MODE=production` can boot (D-36).

### Phase 5

| Criterion | Status |
|---|---|
| OpenAI-compatible provider works | ✅ `OpenAICompatibleProvider`; 13 fixture tests; `npm run ai:check` for a live call |
| OpenRouter can be configured without changing classification logic | ✅ provider/base URL are config; no vendor branch in the service |
| Model output is schema-validated | ✅ Zod schema over the nine categories; invalid output is `schema_invalid`, not retried |
| Classification results are persisted | ✅ existing `MessageRepository.setClassification`, unchanged |
| Interested responses create research jobs | ✅ lifecycle guard (Phase 3) drives `pipeline_pending` |
| Opt-outs are handled deterministically | ✅ `opt_out` path in `ClassificationService` (Phase 3), unchanged |
| Ambiguous messages enter human review | ✅ `needsHuman` lifecycle guard (Phase 3) |
| Classification failures can be retried safely | ✅ failures throw; the message is not marked classified until a result is persisted |

**Gate:** passed. The simulated classifier is now replaceable by a real model
without touching workflow rules. A live OpenRouter call succeeded through
`npm run ai:check` once the key was configured, returning
`requesting_information` (0.95 confidence, 16.6 s) for the pricing sample.

### Phase 6

| Criterion | Status |
|---|---|
| Every execution is recorded before the process starts | ✅ Phase 3 `AgentExecutionService.start`, unchanged |
| The provider starts a process | ✅ `ProcessSupervisor`, `FreebuffAgentRunner` and `FreebuffGuiAgentRunner`; 33 tests; the GUI path was run live |
| Working directory, approved environment, pid, exit codes, output capture | ✅ supervisor; the GUI adapter reports the console pid |
| Timeouts terminate the process tree | ✅ `timeoutMs` + `taskkill /t /f` on Windows, plus the live-session daemon |
| Cancellation terminates the execution | ✅ `cancel()`, including a cancel that arrives during the probe or the TUI wait |
| A process exit is not task success | ✅ exit 0 and a finished TUI turn both return a completion candidate; the validator decides |
| An exit without a callback is detected | ✅ existing reaper marks `completion_missing` |
| An unknown provider fails cleanly | ✅ `ConfigError` listing registered names |
| A different provider can be substituted | ✅ one `register()` call; no workflow change |
| The configured CLI can actually run | ✅ `AGENT_PROVIDER=freebuff-gui` on Windows (live: task submitted, `READY` read back). Headless `freebuff` v0.2.38 still refuses with a precise error |
| Review tool and MCP server | 🟡 review is HTTP (`POST /api/agent-executions/:id/review`, Phase 7); MCP server not implemented |

**Gate:** met for the attended Windows path through `freebuff-gui` (verified
live). The headless path remains blocked until a CLI with a prompt interface or
a wrapper is configured. The MCP server is still pending; the review tool landed
in Phase 7 as HTTP endpoints.

### Phase 7

| Criterion | Status |
|---|---|
| An interested test business enters the research queue | ✅ classification → `pipeline_pending` → `PipelineService.start` publishes `research_business`; covered by the workflow tests |
| A research worker starts an external agent | ✅ `runAgentStage` starts the execution; with `AGENT_PROVIDER=freebuff-gui` that is the live TUI adapter |
| The agent can access its assigned context | ✅ facts in the prompt and the full context in `.freebuff-task.md` |
| The agent can write its research package | ✅ workspace path + prompt contract; schema and on-disk checks |
| The agent can report progress | ✅ `POST /api/agent-executions/:id/progress`, URL/token in the task file; the GUI runner also reports launch/submit progress |
| The agent can request human review | ✅ `POST .../review` with the execution token, or `research/review-request.json` without HTTP |
| The completion callback reaches the backend | ✅ HTTP `complete` route and the runner → `AgentExecutionService.complete` path; both validate before advancing |
| Research artifacts are validated and persisted | ✅ schema, sources, asset/logo paths, notes; `research_packages` + JSON on disk |
| Invalid or incomplete research does not automatically proceed | ✅ invalid → stage failure; partial/review → `research_review` with no design task |
| §11.4 completion steps 1–7 and 9 | ✅ active execution (token + status), files, schema, claims, assets, critical fields, save, park-or-enqueue |
| §11.4 step 8 (completed or partially completed) | ✅ the queue task is `succeeded`; the *research result* is `complete` and the *execution* `completed`, or the result is `partial` and the execution `awaiting_review` (D-66) |

**Gate:** met for the simulated workflow, the callback contracts, and the
validator/persistence rules. A *full live research run* cannot be scheduled yet:
`APP_MODE=simulation` always uses the simulated runner, and
`APP_MODE=production` is still blocked by the missing deployment adapter
(Phase 9). The `freebuff-gui` runtime itself was live-verified in Phase 6; the
first real research turn will be the Phase 9 gate.

### Phase 8

| Criterion | Status |
|---|---|
| A business with approved research can enter pre-design | ✅ design task enqueued on research completion or approval |
| Pre-design produces a valid design package | ✅ `design/design-package.json` schema + on-disk image checks |
| Development uses the configured template | ✅ `selectTemplate(category)` → `dental-static` → `site-template/template` |
| Development runs in an isolated workspace | ✅ `data/businesses/<id>/website`, template copied in |
| The generated website builds successfully | ✅ static copy + substitutions; a failing build command fails the stage |
| The agent reports completion | ✅ `website/build-report.json` with files and checks |
| The backend validates the output | ✅ files, entry point, title, placeholders, local assets, allowed hosts, business name, phone, no template identity |
| A failed build does not trigger deployment | ✅ `failed_build` / `invalid_development` leave the run in `development_failed` with no deploy task |

**Gate:** met for the template path. Two limits are recorded rather than hidden:
the template's non-identity copy (the Ibadan description, sample team names, and
testimonials) is left untouched because the brief is name/contact/assets only,
and the template loads its CSS framework, fonts, icons, and stock imagery from
CDNs, so a deployed page needs internet access.

### Phase 9

**Adapter:** `src/providers/deployment/vercel.provider.ts` implements
`DeploymentProvider`. It creates (or reuses) the project, clears deployment
protection, uploads the business's `website/` directory as inline base64 files,
polls the build to a terminal state, and returns the URL only after validating it
*and* fetching it anonymously. `build-report.json` and dotfiles are excluded from
the upload; `.git` and `node_modules` are skipped.

**What the live run changed (2026-12-01).** Three defects existed only at the
account level and were invisible to a scripted API:

1. **The URL was not public.** The account has Vercel Authentication on every
   deployment (`ssoProtection.deploymentType: all_except_custom_domains`), so a
   preview URL answered `302 → vercel.com/sso-api`, i.e. a Vercel login page. A
   prospect clicking the follow-up link would never see the site. The adapter
   now sends `PATCH /v9/projects/:name {ssoProtection: null}` before each deploy
   and fails with `deployment_not_public` if an anonymous `GET` does not return
   `2xx`.
2. **The files were published as base64 text.** `files[].data` defaults to
   UTF-8, so the site served a 88 KB wall of base64. Every file now carries
   `encoding: 'base64'`.
3. **A wrong `VERCEL_TEAM_ID` is indistinguishable from a dead token.** Every
   call answers `403 forbidden`; the adapter now names the applied team scope in
   the error message. The ID must be the full `team_…` value.

**Selection:** `src/providers/from-env.ts` is now the single composition root,
called by both `src/server.ts` and `workers/environment.ts`, so a deployment
worker cannot build a different provider bundle than the API reports.
`DEPLOYMENT_PROVIDER=vercel` with no `VERCEL_TOKEN` is a boot-time
`ConfigError`, not a failed deployment later.

| Criterion | Status |
|---|---|
| A validated website enters the deployment queue | ✅ unchanged from Phase 8; the deploy task carries `idempotencyKey.deployment(businessId, version)` |
| Vercel receives the correct project workspace | ✅ the workspace's `website/` directory, entry point required, internal report excluded |
| Deployment status is tracked | ✅ `readyState` polled (`QUEUED`/`INITIALIZING`/`BUILDING`/`READY`/`ERROR`/`CANCELED`), plus `getStatus`/`cancel` |
| A preview URL is retrieved and persisted | ✅ returned only when the build is READY, the URL is `https` on `.vercel.app`, **and** an anonymous request gets `2xx`; stored on the deployment row and in `deployment.completed` |
| Failed deployments do not enqueue WhatsApp follow-ups | ✅ any failure returns `status: 'failed'`; the service records it and calls `onStageFailed` (existing failure tests) |
| Duplicate deployment jobs do not create uncontrolled duplicate deployments | ✅ the queue idempotency key collapses duplicate enqueues; project creation treats a 409 as "already exists"; a build retry is a new deployment, as intended |

**Gate:** met, including a live run against the real API. The application
template was deployed with `VERCEL_TARGET=preview` (deployment
`dpl_5KRqNkv5pNPzRFkXWFbpZxNXKSN4`): build reached READY, the URL was
`https://*.vercel.app`, an anonymous fetch returned `200` with the template's
HTML (66,642 bytes, title intact), `assets/logo.png` and `images/hero.png`
returned `200 image/png`, and `coming-soon.html` returned `200`. Cost: ~30 s per
deployment at ~3.5 MB. One limit remains: this was the static template, not a
site produced by a live agent run.

### Phase 10

**Two messages, one confirmation.** A confirmed deployment now produces the
preview itself (`send_preview`, outreach queue) and a timed nudge
(`send_followup` with reason `preview_nudge`, follow-up queue, default +1 h).
Both are durable outbox tasks and both send through `MessageDispatchService`, so
suppression, attempt rows, idempotency, retry, and reconciliation are shared with
outreach instead of reimplemented in a second send path.

**Deployment-backed, not URL-backed.** The jobs carry `deploymentId`, never a
URL. `workers/processors.ts` loads the deployment row and refuses to send when
the row is missing, belongs to another business, is not `deployed`, or has no
URL: it records `preview.skipped` in the business history and returns `blocked`
without creating a message or a send attempt. The body is rendered from that
row's URL at send time, so the link a prospect receives is the link the database
recorded — not a value captured when the job was queued.

**Message copy is operator-controlled.** `PREVIEW_MESSAGE_TEMPLATE` overrides the
preview text and is rejected at boot unless it contains both `{{businessName}}`
and `{{url}}`; blank keeps the built-in copy. The nudge has its own template
(`preview.nudge.v1`) because a generic follow-up has no URL to offer. The old
"Simulated preview (not a live website)" wording is gone: the message describes a
real, verified deployment, and the `simulated` column on the message row records
that a run was a drill.

| Criterion | Status |
|---|---|
| Successful deployment creates a follow-up job | ✅ `pipeline.onDeployed` publishes `send_preview` and schedules the nudge, both idempotently keyed per business and generation version; a failed deployment publishes neither |
| The worker uses the correct business and deployment | ✅ the deployment id comes from the job, and the row must belong to `job.businessId` |
| The correct preview URL is included | ✅ rendered from `deployments.url` at send time; no URL on the row means no message |
| Opt-out checks are enforced | ✅ the dispatch suppression check runs before any provider call, returns `blocked` with reason `suppressed`, and cancels pending tasks |
| The send attempt is persisted | ✅ one `send_attempts` row per attempt, with the provider result and error |
| Failed or uncertain sends are handled safely | ✅ an uncertain send is recorded, not retried blindly; `reconcile_send` resolves it later. A blocked preview leaves the business `deployed`, so the situation stays visible |
| The business history records the result | ✅ `message.sent` / `message.failed` / `message.uncertain` events, plus `preview.skipped` for a refused send; the nudge moves `deployed` → `completed` through `followup.sent` |

**Gate:** met in simulation end to end. Not yet exercised against a real
WhatsApp recipient: the preview has been sent only through the simulated
provider (known issue 14). Baileys sends free-form messages as a linked account,
so no approved template is needed; a Cloud API adapter would need one for the
nudge outside the 24-hour window.

---

## Tests executed

Phase 10 verification (2026-12-01): `tests/services/followup.preview.test.ts` →
**10 passed**: the preview sends the deployment URL as a persisted message with
one send attempt and a `message.sent` event; an operator template is used
verbatim; a failed deployment with no URL and an unknown deployment are both
refused with a recorded `preview.skipped`; an opted-out recipient blocks with no
message or attempt; the nudge carries the stored URL and completes the business;
scheduling a nudge without a deployment id throws; and the template config
rejects a missing `{{url}}` or `{{businessName}}`, keeps a valid template, and
treats blank as unset. The existing workflow tests still pass (happy path,
classification/opt-out, every pipeline failure). Full suite after Phase 10:
**329 passed / 1 skipped across 32 files** (33 including the Redis smoke test,
skipped). `tsc --noEmit` → clean.

Phase 9 verification (2026-12-01): `tests/providers/vercel-deployment.test.ts` →
**16 passed** against a scripted Vercel API (no network): upload contents,
`encoding: 'base64'` on every file, preview target, protection cleared via
`ssoProtection: null`, anonymous public check with no token, project 409 reuse,
failed build, rejected URL host, login-wall redirect (one attempt, no retries),
propagation retry, timeout with cancel, missing workspace (zero API calls), auth
failure and its team-scope hint, `getStatus` mapping, and the config rules (no
provider → `undefined`, missing token → `ConfigError`, unknown provider rejected
at parse time). Full suite: **319 passed / 1 skipped across 31 files** (32
including the Redis smoke test, skipped). `tsc --noEmit` → clean.

Phase 9 live verification (2026-12-01): one real preview deployment of
`site-template/template` through `VercelDeploymentProvider`, then an independent
`curl`: `200` HTML with the expected title, `200 image/png` assets, no login
redirect. The run is what surfaced the three defects listed in the Phase 9
section; the earlier scripted-API pass had reported success for a deployment
that served base64 text behind a login page.

Phase 8 verification (2026-12-01): `tests/website/customizer.test.ts` → **4
passed** (name/phone/logo/founder substitution, monogram fallback, independent
validation acceptance, and rejection of a site that keeps the template
identity). The happy-path workflow now also asserts the generated `index.html`
carries the seeded business name and number and none of the template's. The
pipeline-failure suite still blocks deployment on a failed build and on an
invalid development artifact. `tsc --noEmit` → clean.

Phase 7 verification (2026-12-01): 16 new tests —
`tests/modules/research.prompt.test.ts` (3),
`tests/services/workflow.research-review.test.ts` (4),
`tests/api/research-review.test.ts` (4),
`tests/services/research.validation.test.ts` (5) — all passing. The happy path
now also asserts a persisted `complete` research package. `tsc --noEmit` and
`tsc -p tsconfig.build.json` → clean. The full suite is **299 passed / 1 skipped
across 30 files**.

Phase 6 verification (2026-12-01): `tests/providers/agents/` → **33 passed**
(`freebuff.runner` 14, `freebuff-gui.runner` 14, `supervisor` 5);
`tsc --noEmit` → clean. The full suite is **283 passed / 1 skipped across 26
files**. The headless probe still reports `freebuff.cmd` **v0.2.38**,
`promptInterface: none` (`Usage: freebuff [options] [command]`), so the
`freebuff` adapter still refuses to start. The `freebuff-gui` adapter was run
live: each run launched the TUI, submitted the rendered task file, read `READY`
from the chat store and left no window or process behind. A live probe also
confirmed that `list_apps` reports the `Start-Process` pid as the console.

Phase 5 verification (this session): `tests/providers/ai-classifier.test.ts` →
**13 passed**; `tests/services/workflow.classification.test.ts` → **6 passed**;
`tsc --noEmit` → clean. `npm run ai:check` was run twice: first with an empty
key, where it correctly reported `OPENROUTER_API_KEY` as unconfigured, and then
with the key configured, where it exited 0 with a schema-valid classification
(`requesting_information`, confidence 0.95, 16648 ms). The live path is proven;
the full suite was **237 passed / 1 skipped across 22
files** before this phase (superseded by the 2026-12-01 result above).

| Suite | Tests | Result |
|---|---|---|
| `tests/domain/lifecycle.test.ts` | 24 | pass |
| `tests/domain/task.test.ts` | 13 | pass |
| `tests/domain/phone.test.ts` | 29 | pass |
| `tests/database/business.repository.test.ts` | 8 | pass |
| `tests/services/business-lifecycle.service.test.ts` | 8 | pass |
| `tests/services/workspace.service.test.ts` | 12 | pass |
| `tests/services/import/csv.test.ts` | 10 | pass |
| `tests/services/import/columns.test.ts` | 14 | pass |
| `tests/services/workflow.happy.test.ts` | 1 | pass |
| `tests/services/workflow.classification.test.ts` | 6 | pass |
| `tests/services/workflow.pipeline-failures.test.ts` | 8 | pass |
| `tests/services/workflow.resilience.test.ts` | 5 | pass |
| `tests/queues/sqlite-driver.test.ts` | 19 | pass |
| `tests/queues/worker.test.ts` | 3 | pass |
| `tests/api/health.test.ts` | 5 | pass |
| `tests/api/imports.test.ts` | 18 | pass |
| `tests/api/businesses.test.ts` | 17 | pass |
| `tests/api/workflow.test.ts` | 5 | pass |
| `tests/providers/baileys-provider.test.ts` | 18 | pass |
| `tests/providers/whatsapp-normalize.test.ts` | 10 | pass |
| `tests/providers/rate-limit.test.ts` | 4 | pass |
| `tests/providers/ai-classifier.test.ts` | 13 | pass (Phase 5) |
| `tests/providers/agents/freebuff.runner.test.ts` | 14 | pass (Phase 6) |
| `tests/providers/agents/freebuff-gui.runner.test.ts` | 14 | pass (Phase 6) |
| `tests/providers/agents/supervisor.test.ts` | 5 | pass (Phase 6) |
| `tests/modules/research.prompt.test.ts` | 3 | pass (Phase 7) |
| `tests/services/workflow.research-review.test.ts` | 4 | pass (Phase 7) |
| `tests/api/research-review.test.ts` | 4 | pass (Phase 7) |
| `tests/services/research.validation.test.ts` | 5 | pass (Phase 7) |
| `tests/website/customizer.test.ts` | 4 | pass (Phase 8) |
| `tests/providers/vercel-deployment.test.ts` | 16 | pass (Phase 9) |
| `tests/services/followup.preview.test.ts` | 10 | pass (Phase 10) |
| `tests/queues/bullmq-smoke.test.ts` | 1 | **skipped (no Redis)** |

Also executed:
- `tsc --noEmit` → clean.
- `tsc -p tsconfig.build.json` → clean.
- Live boot on a scratch database → `GET /health` `200` with `mode: simulation`,
  database and sqlite queue `up`, redis `not_configured`;
  `GET /api/simulation/status` listed all four simulated providers, 0 pending
  outbox rows, 0 active executions.

Earlier phases (Phase 1 and 2) were additionally verified live: multipart CSV
upload, re-upload dedupe, dry run, `PATCH` rejecting `status`.

---

## Known issues

1. **BullMQ driver not adapted to the `QueueDriver` interface.** `QUEUE_DRIVER=bullmq`
   throws a clear error rather than silently falling back.
2. **Import runs inside the request.** Bounded by the 10 MB cap, but a very large
   file holds the connection open. Move to the queue when it matters.
3. **Concurrent imports can race.** `businesses.phone` is intentionally not
   unique, so two simultaneous imports of the same file can both create a
   business. Serialise imports before enabling parallel use.
4. **A crash mid-import is not resumable.** The `pending` import record makes it
   visible; re-uploading is safe because of the duplicate rules.
5. **`npm.ps1` blocked** by PowerShell execution policy. Use `npm.cmd` / `npx.cmd`.
6. **Version string hardcoded** in `src/server.ts`.
7. **Agent stages run inside the worker process.** The worker awaits the external
   agent (runner timeout 5 minutes) instead of detaching an agent host process.
   Agent queues therefore use a 15-minute lease. Plan §11.1's "the worker must
   not wait" remains a Phase 11 reliability item (D-64).
8. **Workers are separate processes.** `src/server.ts` starts the outbox flush and
   the execution reaper, but not the six queue workers. Running the pipeline
   needs `npm run worker:<queue>` alongside the server; a single `all` entry point
   is not written yet.
9. **Follow-ups are delayed tasks, not timers.** `FollowUpService.schedule()`
   enqueues the task with `availableAt = dueAt`, so a due follow-up waits for the
   next 500 ms poll and needs a `followup` worker running. Nothing is lost if the
   process is down at the due moment.
10. **Agent stages use `maxAttempts: 1`.** Recovery from a crashed agent relies on
    the execution reaper (60 s interval), not on task retries, so a crashed stage
    can take up to a minute to be re-queued.
11. **Unmatched inbound messages are only listed.** They are persisted and served
    at `GET /api/messages/unmatched`, but nothing assigns them to a business yet.
12. **Import and API are unauthenticated.** There is no operator authentication on
    any route, including the outreach and opt-out endpoints.
13. **`APP_MODE=production` has never booted.** All four adapters now exist
    (Baileys WhatsApp, direct classification, `freebuff-gui`, Vercel), but a
    production boot still needs `WHATSAPP_PROVIDER=baileys`,
    `CLASSIFICATION_PROVIDER` plus its key, `AGENT_PROVIDER=freebuff-gui` with
    its executables, and `DEPLOYMENT_PROVIDER=vercel` plus `VERCEL_TOKEN`. Any
    omission is a `ConfigError` naming it; nothing falls back to simulation. The
    Vercel adapter has since been exercised live on its own, through a direct
    `deploy()` call rather than a production server boot.
14. **The WhatsApp number is linked**, via the QR flow (`--qr` renders the QR in
    the terminal). The inbound listener runs while `whatsapp:link` is open. A real
    send is still to be recorded; the CLI is the integration surface until the
    pipeline can boot in production.
15. **The configured free model has no JSON mode.**
    `CLASSIFICATION_PROVIDER=openrouter`,
    `CLASSIFICATION_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free`, and the key are
    all configured, and the live call succeeds. That endpoint advertises only
    `temperature` and `max_tokens`, so the adapter's JSON-mode fallback is
    permanently engaged (D-51) and classification relies on the prompt demanding
    JSON plus the Zod validator. A free model that advertises `response_format`
    (`google/gemma-4-31b-it:free`, `nvidia/nemotron-3.5-super-vl:free`) would be
    more robust if reliability becomes a problem.
16. **Free OpenRouter endpoints need a data-policy opt-in.** The account must
    enable free-model publication in OpenRouter's privacy settings, otherwise the
    request returns `404 No endpoints available matching your data policy`. It is
    already enabled on this account — the live call returned a model response, not
    that error.
17. **The Freebuff CLI has no headless prompt interface.** Measured with our own
    probe: `freebuff.cmd` v0.2.38 reports `promptInterface: none`
    (`Usage: freebuff [options] [command]`). `AgentProviderName=freebuff`
    therefore refuses each execution with a `ConfigError` rather than spawning a
    TUI. See `freebuff#947`; `freebuff#1477` proposes accepting a prompt.
    `@codebuff/sdk` is not a workaround: it requires a paid `cb_…` key, and
    Codebuff is shutting down on 2026-12-01.
18. **The MCP tool server is not implemented.** Agents do not receive MCP tools
    named `report_task_completion` or `request_human_review`; they get the same
    operations as HTTP endpoints, with the scoped token in the task file, plus
    the file-based review fallback. The review route requested by §10.7 now
    exists (Phase 7); the MCP wrapper (§10.9) is still pending.
19. **Baileys is an unofficial client.** WhatsApp's terms forbid it; the number
    can be restricted or banned, especially during cold outbound. Also, accounts
    linked with a passkey cannot link a device through Baileys. This is an
    accepted, documented risk, not a bug to fix.
20. **Research review has an API but no UI.** Approve/reject is
    `POST /api/pipeline-runs/:id/review`; the dashboard is Phase 12. Like every
    other route, it is unauthenticated until operator auth is added.
21. **Human review is research-only.** A design or development agent cannot ask
    for review yet; those stages still have only retry/fail semantics.
22. **No mixed simulation/real-agent mode.** `APP_MODE=simulation` always uses the
    simulated runner (by design: simulation must not reach real providers), and
    `APP_MODE=production` still cannot boot without every adapter configured. The
    first live research run therefore waits on known issue 13. The GUI runtime
    has been live-verified on its own (Phase 6).
23. **A short `VERCEL_TEAM_ID` fails every call with 403.** It was set to a
    7-character value; the account's team ID is
    `team_j9qZ518RWKo6w4wgS9x035vA` (`slug: hyphen9`). **Fixed 2026-12-01** in
    `.env`, and a team-scoped preview deployment then succeeded. The trap
    remains generic: a wrong scope looks exactly like a dead token, so the
    adapter now names the scope in a 401/403 message.
24. **Generated sites still carry the template's absolute URLs.** The customized
    `index.html` keeps `og:url=https://penieldentalclinic.vercel.app/` and
    `og:image=https://penieldenta1clinic.vercel.app/images/og-image.jpg`, so a
    shared preview advertises another clinic's domain and image. The customizer
    rewrites name, WhatsApp number, logo, and founder photo (D-72), and the
    validator checks identity text, but these meta tags are neither rewritten nor
    checked. Social-preview substitution belongs with the Phase 8 copy work
    (next task, item 4); until then a deployed site's link preview is misleading
    even though the page itself is correct.

---

## Decisions made

| ID | Decision | Rationale |
|---|---|---|
| D-01 | Implement BullMQ as specified; no mock substitution | Plan §2.2 forbids mocks as production integrations. Superseded by D-11. |
| D-02 | The application runs on a persistent host; Vercel deploys only generated sites | A Vercel-hosted app cannot hold a persistent local SQLite file. |
| D-03 | `tasks` gains queue, priority, dependency, idempotency, attempt, and lease columns | Required by the task contract; additive only. |
| D-04 | Two state machines: business lifecycle and pipeline run | One 35-state enum would encode "stage × outcome" in every value. |
| D-05 | New `src/domain/` layer for pure rules | The plan has no home for I/O-free logic. |
| D-06 | ESM + `module: NodeNext`, `.js` extensions | Node 24 native ESM; no bundler for a server. |
| D-07 | Tests in `tests/`, excluded from the build config | Keeps `dist/` clean; `tsconfig.json` still typechecks tests. |
| D-08 | Tests use in-memory SQLite with the real migration | Proves the migration works, not a hand-built schema. |
| D-09 | `bullConnectionOptions()` is unannotated | BullMQ 6 and ioredis 6 ship incompatible `RedisOptions` types. |
| D-10 | Worker processors throw on every job | A stub returning success would masquerade as a working integration. |
| D-11 | SQLite is the default queue driver; BullMQ is retained but unwired | No Redis/Docker available. The queue is behind `QueueDriver`, so the transport is replaceable. The SQLite driver also enqueues in the same transaction as the status change — the outbox guarantee §5.3 asks for, which BullMQ cannot provide. |
| D-12 | `QUEUE_DRIVER=sqlite\|bullmq` selects the transport | Explicit, validated, and fails loudly instead of falling back. |
| D-13 | Polling (500 ms) rather than pub/sub | SQLite has no notification channel; leases make polling safe. |
| D-14 | `businesses.website` added | `research_business` takes a `website` in `knownFacts`; adding it now avoids a later migration. |
| D-15 | `imports.report` added alongside `imports.errors` | `errors` is the failure subset; the full per-row outcome must be persisted, not just returned. |
| D-16 | Duplicate identity is E.164 phone + normalised name | Makes re-imports idempotent without merging genuinely distinct businesses that share a number. |
| D-17 | Default phone region is Nigeria (+234) | The operator's market. Explicit international numbers are honoured, not forced through Nigerian rules. |
| D-18 | `csv-parse` and `multer` are dependencies | Hand-rolled CSV parsing is a known source of silent corruption; multipart handling is not worth writing. |
| D-19 | `PATCH /api/businesses/:id` cannot set `status` | Status is owned by `BusinessLifecycleService`; a strict schema makes the attempt a 400 instead of a silent no-op. |
| D-20 | New `pipeline_runs` table holds one website generation | A run is a row with its own status, stage attempts, artifacts, and preview URL; the business row only points at the latest one. |
| D-21 | `messages` gains `task_id`, `outbound_kind`, `classification`, `classification_confidence`, `classified_at` | Classification is stored on the message it classifies, so re-classification is visible and the outbound kind needs no join. |
| D-22 | `businesses.follow_up_due_at` drives the `followup.due` guard | The guard needs a time, not a boolean, so the transition stays pure. |
| D-23 | `simulated` + `scenario` columns on six tables | Plan §8.5 requires simulated activity to be distinguishable persistently, not only in logs. |
| D-24 | Task ids are deterministic from the idempotency key | A duplicate publication collides on the primary key instead of creating a second logical task. |
| D-25 | Provider idempotency key is per attempt (`${messageId}:a${attemptNumber}`) | A crash-retry of the same attempt dedupes; a deliberate retry is allowed to send again. |
| D-26 | Outbox topic is `task.enqueue`; `flush()` publishes immediately and retries failed rows | Immediate flush keeps the happy path fast; the periodic flush covers crashes. |
| D-27 | Artifact validators are authoritative | An agent may never report its own success; a build report claiming `ok: true` is re-checked on disk. |
| D-28 | Simulated deployment URLs use the reserved `.invalid` TLD | The URL cannot resolve, so a fixture preview cannot be mistaken for a deployed site. |
| D-29 | Agent callback tokens are 32 random bytes, stored as SHA-256 hashes | The plaintext token is shown once at start and never persisted. |
| D-30 | The preview nudge is a `send_followup` with reason `preview_nudge` | One outbound path and one template mechanism instead of a second send service. |
| D-31 | One `createServiceContext()` shared by the HTTP app and all workers | A job cannot take a different code path depending on which process picked it up. |
| D-32 | `AgentExecutionService.start()` takes the provider name | The execution records which adapter produced it instead of a hardcoded name. |
| D-33 | `agent_crash` rethrows and leaves the execution `running`; `agent_no_callback` returns and lets the reaper time it out | A crash should be retried by the queue; a silent exit should be caught by the reaper, not retried forever. |
| D-34 | Agent stages use `maxAttempts: 1` | Recovery is driven by the execution reaper calling `pipeline.onStageFailed`, so a task retry would duplicate the execution. |
| D-35 | WhatsApp transport is Baileys 7.0.0-rc14, pinned, on a dedicated number | The only option that can send the existing free-form outreach text from a local host; Cloud API needs approved templates and a public webhook. Risk documented in `docs/design/WHATSAPP_TRANSPORT.md`. |
| D-36 | One real adapter does not unlock production mode | `createProductionProviders()` throws with the missing list; a simulated classifier in production would be a silent lie. Per-provider staging is a later, explicit change. |
| D-37 | Only a provider message id counts as `sent`; only a definite refusal counts as `failed` | A duplicated cold message is worse than a delayed one, so ambiguity becomes `uncertain` and is reconciled, never re-sent. |
| D-38 | `queryMessage()` answers from a local cache plus delivery receipts | WhatsApp has no server-side delivery lookup. Unknown ids return `null` so reconciliation waits rather than guessing. |
| D-39 | The rate limiter is in-memory and counts only successful sends towards the recipient cooldown | Protects one process, which is the deployment; a failed attempt should be retryable immediately. |
| D-40 | The WhatsApp CLI is the Phase 4 integration surface | The plan connects WhatsApp before the workflow can use it; the CLI exercises pairing, status, send, and inbound without pretending the pipeline is production-ready. |
| D-41 | The pairing code is requested on the first QR event, never after `makeWASocket` | `requestPairingCode` sends through `sendNode` → `waitForSocketOpen`, which rejects with `Boom('Connection Closed', 428)` on a socket that is not live. Requesting it eagerly is what made `whatsapp:link` die before any QR was shown. |
| D-44 | Credentials are saved before every reconnect | Baileys fires `creds.update` (with `registered: true`) and then closes the socket with 515, and `saveCreds` is fire-and-forget. Reopening before the write lands reloads stale `registered: false` credentials, re-requests a pairing code, and loops. `reconnect()` now awaits the pending save. |
| D-43 | `whatsapp:link` discards credentials whose `registered` flag is false | A device that never registered cannot be reused, but Baileys reloads whatever `creds.json` it finds, so a killed pairing makes every later run fail with `401 Connection Failure` before a QR. Detecting it is cheaper than remembering `--fresh`. A registered device is never touched. |
| D-42 | The adapter reconnects itself, with backoff, except on logout | Baileys does not reconnect on its own. Without it a 428 (idle/refresh) or 515 (`restartRequired`, sent right after a successful pairing) leaves the process waiting for a QR that never comes. 401/403/411/440 are left to the operator because a retry cannot fix them. |
| D-45 | One OpenAI-compatible adapter serves both OpenAI and OpenRouter | Both expose `/chat/completions`; keeping one adapter means no vendor branch ever reaches a workflow service. |
| D-46 | `response_format: json_object`, not strict `json_schema` | OpenRouter proxies models without strict-mode support. The Zod validator is authoritative, so the safety property does not depend on the provider. |
| D-47 | Schema-invalid and unparseable responses are not retried | The prompt did not change, so a second call burns quota without a better chance of success. A retryable failure is a timeout, a 429, or a 5xx. |
| D-48 | `AIProviderError` codes are stable and the queue is the retry owner | The classification task is not marked complete until a result is persisted, so a thrown error retries the task rather than persisting a guess. |
| D-49 | An empty AI credential means "not configured", not an empty secret | `.env` placeholders and variables removed by the operator are both treated as absent, so a missing key is a precise boot error instead of a confusing auth failure from the model API. |
| D-50 | The model's `requiresHumanReview` is advisory only | Lifecycle guards remain authoritative, so model reasoning can never directly trigger an application operation. |
| D-51 | `response_format` is dropped for the process after one capability rejection | Free OpenRouter endpoints often expose only `temperature`/`max_tokens`. A 400/422 that names `response_format` is resent once without it and the adapter stays in plain-JSON mode; the prompt still demands a JSON object and Zod still validates, so correctness does not depend on the parameter. |
| D-52 | Agent roles stay separate from providers, selected by a registry | Plan §10.1/§10.3 require substituting a provider without rewriting workflow services. `createAgentRunner()` returns `undefined` when unset, so production keeps failing by name instead of booting a dead runner. |
| D-53 | The agent adapter is chosen by `AGENT_PROVIDER`, defaulting to unset | A default of `freebuff` would make simulation silently depend on an installed CLI. Unset keeps the Phase 3 guarantee that production names what is missing (D-36). |
| D-54 | The CLI is probed for a prompt interface instead of assumed | The Freebuff CLI has never had a non-interactive prompt path. Guessing an invocation spawns a TUI that waits forever, which is indistinguishable from a hung stage; a probe turns that into a precise `ConfigError` at the first execution. |
| D-55 | Task instructions travel in `.freebuff-task.md`, never in argv | It keeps untrusted text out of a Windows `cmd /c` command line, leaves room for long instructions, and lets any CLI read the task with its normal file tools. |
| D-56 | A zero exit code is a completion candidate, not success | Plan §10.10 separates process exit from task completion. The artifact validator stays authoritative, exactly as with the simulated runner (D-27). |
| D-57 | The TUI driver is a separate provider, `freebuff-gui`, not a fallback inside `freebuff` | Falling back would turn an explicit "run an interactive app on this desktop" decision into a silent side effect of selecting `freebuff`. It also keeps the headless adapter honest: it still refuses. |
| D-58 | The console is launched with `Start-Process`, and its pid is the window pid | A detached `spawn` from a windowless parent did not create a console that Munim could see; a probe showed `list_apps` reporting exactly the `Start-Process` pid for the console. |
| D-59 | Submission is proven by Freebuff's chat store, not by having pressed Enter | Typing during the splash/fingerprint/ad screens is silently discarded. The marker in a stored user message is the only honest signal, so the runner settles 30 s and retries every 20 s until it appears. |
| D-60 | `press_key` modifiers are a field, not part of the key name | `{ key: 'ctrl+a' }` is accepted but types the literal text `ctrl+` into the console; `{ key: 'a', modifiers: ['ctrl'] }` is the real combination. Observed live and covered by the retry test. |
| D-61 | Turn completion is read from `chat-messages.json` / `log.jsonl` | The TUI exposes no completion callback and only a text-area accessibility node. `isComplete` and `"Main prompt finished"` are written by Freebuff itself; the validator still owns success. |
| D-62 | Cleanup kills the console tree and the live-session daemon it created | Freebuff can outlive its console as a headless `freebuff.exe` with a broken parent chain. Comparing `freebuff-live-<pid>.json` files before launch identifies only this run's instances, so a pre-existing user session is untouched. |
| D-63 | `AGENT_GUI_SETTLE_MS=30000`, `AGENT_GUI_RETRY_MS=20000` | Live runs showed acceptance between one and four attempts, with the first attempt at 30 s succeeding on a warm start. Longer settles make every stage slower; shorter ones only add discarded attempts. |
| D-64 | Agent stages still run inside the worker; agent queues use a 15-minute lease | Detaching a real agent host is a Phase 11 reliability change (new process, cross-process cancel). A 120 s lease would be reaped during a normal 1–3 minute agent turn and start a second execution for the same stage. |
| D-65 | The research artifact stays one self-contained `research/research-package.json` plus `research/notes.md` | The plan lists `research.json` + `sources.json`; two files can disagree, and a cross-file check would duplicate the schema. Sources stay embedded with URL, type, claims, retrieval time, notes, and verification status, and the validator still checks every reference. |
| D-66 | Partial research is recorded on the research row (`partial`) and the execution (`awaiting_review`), not as a new queue-task status | The task is the job of running the agent; it did run. Inventing `partially_completed` would ripple through the queue driver and every status check for no workflow gain. |
| D-67 | `awaiting_review` is terminal for the execution but not for the pipeline run | A duplicate completion callback must not decide a parked stage. Only `POST /api/pipeline-runs/:id/review` can approve or reject, and duplicate approvals see a conflict. |
| D-68 | Automatic advance requires a category, a location, and `verification.status = complete` | These are the fields design cannot invent honestly. Colours and a logo are not critical (design has a fallback), and a missing website is normal for the target market. |
| D-69 | Human review can arrive over HTTP or as `research/review-request.json` | The GUI agent may not have a working HTTP tool; a file keeps the request local. An unparseable file still parks the stage, so a lost request is never silently ignored. |
| D-70 | One `research_packages` row per pipeline run, upserted on duplicate callbacks | The validated JSON also stays on disk; the row is what the API serves and what approval references. The unique index makes a replayed completion update instead of creating a second result. |
| D-71 | The provided template is registered and application-owned; the agent copies it and never edits it in place | Plan §12.1 forbids arbitrary template selection or modification. One registry entry also makes selection deterministic across retries. |
| D-72 | Development's brief is exactly name, WhatsApp contact, logo, and optional founder photo | The operator asked for the template to be personalized, not redesigned. A narrow brief is also checkable deterministically. |
| D-73 | A template declares the remote hosts it may load; the validator allows only those | Vendoring Tailwind, Font Awesome, and Google Fonts is a larger change than the brief, and a blanket "remote is fine" rule would let a business image leave the workspace. |
| D-74 | No researched logo means a generated monogram, never the template's logo | Another business's mark on a generated site is a false identity claim, even when the file name is generic. |
| D-75 | Deployment re-validates with the same expectations | Plan §12.5 and D-27 make the backend authoritative; a second check means no path can deploy a build the completion service would reject. |
| D-76 | Vercel is the only deployment adapter, behind `DeploymentProvider` | Plan §13.1 names Vercel first and requires swappability. Every endpoint, upload format, and build state stays in `vercel.provider.ts`; no workflow service names Vercel. |
| D-77 | A deployment is `deployed` only when the build is READY and the URL passes host validation | Plan §13.3 forbids assuming success from an accepted request. Requiring `https` on a declared host also prevents recording someone else's URL as our preview. |
| D-78 | Deployments default to `VERCEL_TARGET=preview` | Each generation gets its own URL, so re-running a business never replaces a page a prospect is already viewing. Production aliases remain a deliberate opt-in. |
| D-79 | `build-report.json` and dotfiles are not uploaded | The report is internal validation state (paths, checks); publishing it leaks workspace details and publishes nothing the visitor needs. |
| D-80 | `from-env.ts` is the only composition root for providers | The server and the workers previously disagreed: workers could not build production adapters at all. One factory means both processes run the same bundle, which is what the deployment worker depends on. |
| D-81 | The adapter clears Vercel Authentication on the project and treats a non-public URL as a failed deployment | A URL behind a login page is worse than no URL: it costs a follow-up message and shows the prospect a Vercel login. Clearing the setting is project-wide, so it is done on every deploy; the anonymous check is what actually enforces D-77, because a READY build proves nothing about who can open it. |
| D-82 | Every uploaded file declares `encoding: 'base64'` | The inline-files API defaults to UTF-8, so the base64 payload was published verbatim. Declaring the encoding is also what keeps binary assets (logos, photos) intact. |
| D-83 | Follow-up jobs carry `deploymentId`, never a URL | A URL baked into a queued payload can drift from the deployment table (a re-run, a corrected URL) and cannot be checked at send time. Loading the row is what makes §14.1 step 2 real, and it turns a missing URL into a recorded skip instead of a message a prospect cannot open. |
| D-84 | The preview message is operator-configurable, and the config must contain `{{businessName}}` and `{{url}}` | §14.1 asks for a configurable message. Requiring both placeholders turns "my message has no link" from a silent product failure into a boot error. |
| D-85 | The nudge keeps its own timer and template, separate from the generic follow-up | Phase 3's timer stays useful (it is the only second touch after a deployment), but a generic follow-up has no URL to repeat. Splitting the template keeps both bodies honest without a second scheduler. |

---

## Next implementation task

**Phase 11 — Workflow Reliability and Recovery (§15).**

Phase 10 is complete: a confirmed deployment publishes the preview message and a
timed nudge, both reading the URL from the deployment row, both refusing to send
when the deployment is not a success or the recipient is ineligible.

1. Transactional outbox hardening: drain the pending-row backlog on startup,
   bound the retry, and expose pending/failed counts (§15.1).
2. Stale-task recovery: reclaim or dead-letter tasks whose lease expired while
   the process was down, and prove a crash mid-send does not duplicate a message.
3. Operator recovery endpoints: retry a failed stage and resume a parked business
   without touching the database by hand.
4. One supervised start command for the server plus all six workers
   (known issue 8).

Also outstanding, in the order they unblock the most:

- **One real WhatsApp preview** (known issue 14): send to the linked
  number, confirm the delivered text carries the deployed URL, and record the
  inbound reply. This is the last unproven link in the chain.
- **One live agent run** producing a site that is then deployed (known issue 13).
- **The template's `og:url` / `og:image`** still point at the original clinic
  (known issue 24), and its CDN dependencies stay a declared runtime dependency
  (D-73).

**Still outstanding from Phase 4:** one controlled `npm run whatsapp:send` and a
reply proving the inbound path end to end with the linked number. Nothing about
consent blocks this: opt-in is a Cloud API template rule, and the chosen route
sends free-form as a normal account does. The only exposure is account
restriction if recipients block or report — accepted by the operator and
mitigated by pacing plus permanent opt-out suppression.
