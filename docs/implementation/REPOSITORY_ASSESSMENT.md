# Repository Assessment

**Date:** 2026-11-27
**Plan reference:** §2.1 (Inspect before modifying), §3 (Initial Repository Assessment)
**Assessed by:** implementation agent

---

## 1. Existing project structure

At assessment time the repository contained **one file**:

```
Auto-Reach/
└── AI_Powered_Business_Outreach_Implementation_Plan_Revised.md   (2,538 lines)
```

There is no git repository, no `package.json`, no `src/`, no `tests/`, no
`templates/`, no `.env.example`.

**Status: greenfield.** Nothing exists to reuse, and nothing exists to avoid
replacing.

### Additions made during this session, before Phase 1

Two design artifacts were authored to close gaps found in the plan. They are
new, not pre-existing, and are recorded here so later phases do not mistake
them for inherited code:

| Path | Origin | Purpose |
|---|---|---|
| `src/domain/lifecycle.ts` | authored | Business + pipeline-run state machines (plan §5.4 requires a validated transition service but never defines the transitions) |
| `src/domain/task.ts` | authored | Task contract: Zod schema, idempotency keys, claimability predicate |
| `docs/design/STATE_MACHINE.md` | authored | Prose form of the state machines |
| `docs/design/TASK_SCHEMA.md` | authored | Prose form of the task contract |

## 2. Existing backend and frontend frameworks

**None.** No backend framework, no frontend, no dashboard.

The plan specifies Node.js + TypeScript + Express. Nothing contradicts this.

## 3. Existing database configuration

**None.** No SQLite file, no Drizzle configuration, no migrations, no schema.

The plan specifies SQLite + Drizzle ORM. Nothing contradicts this.

## 4. Existing WhatsApp integration

**None.** No library, no credentials, no webhook handler, no message listener.

The plan instructs (§2.1.3) to wrap an existing implementation behind a provider
interface. There is nothing to wrap, so the adapter will be written from
scratch once a provider is chosen. **`WHATSAPP_PROVIDER` is still unset and no
provider has been selected** — this is an open blocker for Phase 4, not for
Phase 1.

## 5. Existing website templates

**None.** `templates/` does not exist. The pipeline in §1 step 12 depends on a
template with known build and validation commands. **A template must be chosen
and committed before Phase 6 (development).**

## 6. Existing deployment functionality

**None.** No Vercel configuration, no token, no CLI invocation.

Note a contradiction in the plan (§ header vs. §5.2): it specifies
`Deployment: Vercel initially` while also specifying local SQLite at
`./data/database.sqlite` and local filesystem workspaces. A Vercel-hosted
application cannot hold a persistent local SQLite file. **Resolution for
Phase 1: the application runs locally / on a persistent host. Vercel is the
deployment target for the *generated customer sites*, not for this
application.** This reading is recorded as decision D-02 in
`IMPLEMENTATION_PROGRESS.md`.

## 7. Existing authentication and configuration mechanisms

**None.** No auth middleware, no `.env`, no configuration loader.

The plan requires `AGENT_TOKEN_SECRET` for agent callbacks (§10.8) but never
defines token issuance or validation. Phase 1 will load configuration through a
single validated module; agent authentication is deferred to the phase that
introduces callbacks.

## 8. Components that can be reused

Nothing inherited. The following authored components are reusable as-is:

- `src/domain/lifecycle.ts` — pure, no I/O, already verified against 10
  behavioural cases.
- `src/domain/task.ts` — pure schema and predicates.

## 9. Components that must be created

Phase 1 scope:

- Node/TypeScript project configuration, build, and test runner.
- Environment loader with runtime validation.
- Structured logger.
- Express application factory, independent of server startup.
- Error-handling and request-validation middleware.
- `GET /health` with dependency status.
- SQLite client, Drizzle schema, migrations, repository layer.
- Business repository + central lifecycle transition service.
- Redis connection and BullMQ queue definitions, producers, and worker entry
  points.

Later phases: CSV importer, WhatsApp adapter, classification, agent providers,
generation, deployment.

## 10. Potential implementation conflicts

| # | Conflict | Resolution |
|---|---|---|
| C-01 | Plan mandates Redis + BullMQ; **Redis is not installed on this machine and Docker is unavailable** | **Resolved.** Queue access is behind a `QueueDriver` interface (`src/queues/contracts.ts`). The default driver is SQLite over the `tasks` table; BullMQ is retained but not wired. `QUEUE_DRIVER` selects. Phase 1 acceptance is met without Redis. |
| C-02 | Plan specifies Vercel deployment + local SQLite (see §6) | Application runs on a persistent host; Vercel is used only for generated sites. Decision D-02. |
| C-03 | Plan's `tasks` table has 7 columns; the authored task contract needs idempotency, attempts, lease, and scheduling columns | Additive columns only; no plan column removed. Decision D-03. |
| C-04 | Plan never defines the business status enum or valid transitions | Implemented in `src/domain/lifecycle.ts`; the repository must not expose a raw `setStatus`. |
| C-05 | Plan says "local-first" but the pipeline spawns long-lived external agent processes | Agent execution is deferred; Phase 1 only provides the queue seam. |
| C-06 | Node 24 is installed; `npm.ps1` is blocked by PowerShell execution policy | All tooling must be invoked as `npm.cmd` / `npx.cmd`. Documented for future sessions. |
| C-07 | Plan's directory root is `business-outreach/`; the actual folder is `Auto-Reach` | Use the repository root. No wrapper folder. |
| C-08 | Plan requires `.env.example` but no `.env` exists | Provide `.env.example` with every variable from §16. |

## 11. Recommended changes to the proposed directory structure

1. **Add `src/domain/`.** Pure business rules (state machines, task contract)
   with no I/O, so they can be tested exhaustively. The plan has no home for
   pure logic that is not an "application service".
2. **Add `src/queues/drivers/`.** Keeps BullMQ behind an interface so the queue
   can be swapped without touching workflow code — consistent with the plan's
   own provider-adapter rule.
3. **Add `tests/` split by layer** (`domain/`, `database/`, `api/`) rather than a
   flat folder.
4. **Defer `workers/` to stubs in Phase 1.** The plan wants worker startup
   scripts; they will exist and start, but their processors are added per phase.
5. **Keep `docs/design/` alongside `docs/implementation/`.** Design rationale
   and progress tracking are different documents with different lifetimes.

## 12. Conclusion

The repository is greenfield and the plan is implementable as written, with two
material deviations that are recorded rather than silently worked around:

- **Queue transport is pluggable, defaulting to SQLite** (C-01). Redis is
  optional; the BullMQ path is retained but not wired.
- **The Vercel/SQLite contradiction** (C-02) is resolved by decision: this
  application runs on a persistent host, Vercel deploys only generated sites.

Phase 1 is complete. Phase 2 (CSV import, business API, workspaces) is also
complete. Proceeding to Phase 3 — Simulated End-to-End Pipeline.
