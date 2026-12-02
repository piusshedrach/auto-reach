# Simulation mode

> Plan §8.1–§8.5. Phase 3 proves the application's own workflow — state
> transitions, persistence, queue, callbacks, artifact validation, retries,
> recovery — without contacting WhatsApp, a model API, an agent CLI, or Vercel.
>
> **Source of truth:** [`src/providers/registry.ts`](../../src/providers/registry.ts)
> and [`src/providers/contracts.ts`](../../src/providers/contracts.ts). This
> document explains it; the code enforces it.

---

## 1. The boundary

```
APP_MODE=simulation | production        # src/config/env.ts, validated enum
```

`createProviders()` is the **only** place a provider is chosen. Workflow
services receive a `ProviderBundle` and never inspect `mode`; there is no
`if (simulation)` branch anywhere in `src/services/`.

| Situation | Result |
|---|---|
| `APP_MODE=simulation` | Four simulated providers, marked `mode: 'simulation'`, `simulated: true` |
| `APP_MODE=production`, no real adapters | `ConfigError` at boot — the process does not start |
| Provider bundle mode ≠ app mode | `ProviderModeMismatchError` |
| Simulation bundle containing a non-simulated provider | `ProviderModeMismatchError` |
| Production bundle containing a simulated provider | `ProviderModeMismatchError` |

So simulation cannot reach a real adapter, and production cannot silently fall
back to a simulated one. Both failures are loud and happen at composition time,
not mid-workflow.

`GET /health` reports `mode`, and `GET /api/simulation/status` reports each
provider's name, mode, and simulated flag. Every simulated record also carries
its own persistent marker (see §5).

---

## 2. Simulated providers

All four implement the same TypeScript interfaces the production adapters will
implement ([`src/providers/contracts.ts`](../../src/providers/contracts.ts)).

| Provider | Name | Behaviour |
|---|---|---|
| Messaging | `simulated-whatsapp` | Records outbound sends with `simulated: true`; accepts an injected inbound reply through the same normalisation/persistence path as the real provider; de-duplicates on the provider message id |
| Classification | `simulated-classifier` | Deterministic fixture rules; no model call, no randomness |
| Agent runner | `simulated-agent` | Writes fixture artifacts into the business workspace, reports progress, and calls the real authenticated completion service |
| Deployment | `simulated-deployment` | Creates a deployment record with a `*.invalid` preview URL; never calls Vercel |

`SimulatedDeploymentProvider` uses the reserved `.invalid` TLD deliberately: the
URL cannot resolve, so a simulated preview can never be mistaken for a live
website.

---

## 3. Scenarios

Determinism is scenario-driven. A scenario is attached to the conversation and
copied onto the pipeline run, so every provider in the chain sees it.

| Scenario | Effect |
|---|---|
| `happy` | Every stage succeeds, deployment included |
| `invalid_research` | Research artifact fails validation → pre-design blocked, `research_failed` |
| `missing_design` | Design package absent → development blocked, `design_failed` |
| `invalid_design` | Design package present but invalid → development blocked, `design_failed` |
| `failed_build` | Website build report `ok: false` (and the validator agrees on disk) → `development_failed` |
| `failed_deployment` | Deployment returns failure → `deployment_failed`, no preview, no follow-up |
| `agent_timeout` | Execution `timed_out` with code `timeout` |
| `agent_cancel` | Execution `cancelled`; business parked in `human_review` with `resume_state` |
| `agent_no_callback` | Runner returns without completing; the reaper later records `completion_missing` |
| `agent_crash` | Runner throws; the execution stays `running` and the queue retries |

Classification fixtures: `interested`, `automated`, `not_interested`,
`ambiguous`, `opt_out`, `requesting_information`, `requesting_call`,
`follow_up_later`. Text rules apply when no scenario is set.

---

## 4. What runs for real during a simulation

Only the external boundaries are simulated. A simulated run still exercises:

- the SQLite queue (`tasks` table): idempotent enqueue, atomic lease claim,
  heartbeat, backoff, dead-lettering, dependency gating;
- `BusinessLifecycleService` and the transition tables in
  `src/domain/lifecycle.ts` — the only path that writes `businesses.status`;
- the outbox (`task.enqueue` rows) and its flush;
- `MessageDispatchService`: suppression, attempt counting, per-attempt provider
  idempotency keys, `uncertain` → `reconcile_send`;
- `AgentExecutionService`: token auth, progress, completion, timeout, cancel,
  stale-execution reaping;
- `StageCompletionService` + `ArtifactsValidator`: on-disk validation before any
  stage advances. A build report claiming success is re-checked, never trusted;
- `PipelineService`: stage advancement, retries, preview, follow-up scheduling;
- the Express routers in `src/api/`.

The simulated agent posts its completion through
`POST /api/agent-executions/:id/complete` with the same Bearer token a real
agent would use, so the callback path is proven, not bypassed.

---

## 5. Observability (plan §8.5)

Simulated activity is distinguishable from real activity without reading logs:

| Where | Field |
|---|---|
| `conversations`, `messages`, `message_send_attempts` | `simulated`, `scenario` |
| `agent_executions`, `pipeline_runs`, `deployments` | `simulated`, `scenario` |
| API responses | `simulated: true` alongside the data |
| `GET /api/simulation/status` | app mode, provider names/modes, queue and execution counters |
| `GET /api/businesses/:id/history` | the existing event history, including callback events and validation outcomes |
| `GET /api/agent-executions/:id` | execution status, progress log, artifact paths, error |
| `GET /api/pipeline-runs/:id` | stage attempts, artifact paths, preview URL, last error |

There is no parallel observability system: simulated records use the same
tables, events, and endpoints as real ones, plus the markers.

---

## 6. API surface added in Phase 3

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/businesses/:id/outreach` | Accept a business for outreach and enqueue the send |
| POST | `/api/businesses/:id/opt-out` | Record a suppression and cancel pending promotional sends |
| GET | `/api/businesses/:id/conversation` | Conversation + messages |
| GET | `/api/conversations/:id/messages` | Messages for a conversation |
| GET | `/api/businesses/:id/tasks` | Tasks for a business |
| GET | `/api/businesses/:id/deployments` | Deployments for a business |
| POST | `/api/simulation/inbound` | Inject a fixture inbound reply (simulation only) |
| GET | `/api/simulation/status` | Mode, providers, counters |
| GET | `/api/messages/unmatched` | Inbound messages that matched no business — never dropped |
| POST | `/api/agent-executions/:id/progress` | Agent progress (Bearer token) |
| POST | `/api/agent-executions/:id/complete` | Agent completion (Bearer token) |
| POST | `/api/agent-executions/:id/failure` | Agent failure (Bearer token) |
| POST | `/api/agent-executions/:id/cancel` | Cancel an execution |
| GET | `/api/agent-executions`, `/api/agent-executions/:id` | List / detail |
| GET | `/api/pipeline-runs/:id`, `/api/businesses/:id/pipeline` | Run detail |
| POST | `/api/pipeline-runs/:id/cancel` | Cancel a run |

A missing callback token is `401`; a wrong one is `401` as well —
`AgentExecutionService.assertToken` throws `AppError(401, 'unauthorized')`.

---

## 7. Deliberate limits

- A simulated send proves the **application's** bookkeeping, not a provider's
  delivery semantics. `uncertain` and reconcile exist so the real adapter in
  Phase 4 has somewhere to report ambiguity.
- The preview URL is `.invalid`; nothing is deployed anywhere.
- Fixture websites are real files in the business workspace and pass the same
  validators as generated ones, but they are not generated by a model.
- The BullMQ smoke test stays skipped: there is no Redis on this machine, and
  the SQLite driver is the selected transport (D-11).
