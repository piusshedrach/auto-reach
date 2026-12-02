# Task schema

> Fills the second gap in the implementation plan: what a unit of queued work
> actually is, and how it is claimed exactly once.

**Source of truth:** [`src/domain/task.ts`](../../src/domain/task.ts) — Zod
schema, idempotency keys, claimability predicate.

---

## What a task is

One durable unit of work, written down before anything acts on it. Its record
*is* the evidence that the work exists. If the process dies mid-flight, the task
is still there, and its lease expires so someone else can pick it up.

A task is **not**:

- a BullMQ job (see below)
- a retry policy (`maxAttempts` + backoff, computed by the worker)
- an agent's output (that is an artifact, validated separately)
- a status (`businesses.status` lives in the lifecycle module)

---

## Transport: SQLite by default, BullMQ optional

The plan mandates Redis + BullMQ. That buys durable, restart-safe dispatch
across multiple machines. This system is single-node, and the same guarantee is
available without a daemon.

| | Redis + BullMQ | SQLite `tasks` table |
|---|---|---|
| Extra daemon to run | yes | no |
| Enqueue in the same transaction as the status change | no — separate store | **yes** |
| Inspectable in DB Browser / `sqlite3` | no | yes |
| Atomic claim | `BRPOPLPUSH` | `UPDATE … RETURNING` |
| Survives reboot | yes (if persisted) | yes |
| Replay a task by hand | awkward | trivial |
| Ops burden | one more thing to keep alive | zero |

The transaction row is the deciding one: §5.3's outbox guarantee — no status
change without its follow-up work — cannot be met by BullMQ, because the job
lives in another process and another store.

Transport sits behind `QueueDriver` (`src/queues/contracts.ts`). `QUEUE_DRIVER`
selects `sqlite` (default, implemented) or `bullmq` (retained, not wired; it
throws rather than silently falling back). **The task contract below is
broker-agnostic** — if throughput ever justifies Redis, the same schema maps onto
a BullMQ job with no change to the domain.

---

## Lifecycle

```
pending ──claim──> claimed ──start──> running ──validate artifact──> succeeded
   ▲                  │                  │
   │                  │ lease expired    │ failure, attempts remain
   │                  ▼                  ▼
   └──────────────── pending            failed ──retry──> pending
                                         │
                                         │ attempts exhausted / non-retryable
                                         ▼
                                        dead  ──> escalation agent or human
```

| Status | Meaning |
|---|---|
| `pending` | Eligible when `availableAt` has passed and `dependsOn` all succeeded |
| `claimed` | A worker holds a lease, has not started |
| `running` | Executing |
| `succeeded` | Artifact validated — not "the agent said so" |
| `failed` | Retryable failure |
| `dead` | Attempts exhausted; needs escalation |
| `cancelled` | Superseded (opt-out, run cancelled, duplicate) |

`dead` is the escalation trigger. A cron sweeps `dead` and either re-queues with
a different strategy or hands the task to a diagnostic agent.

---

## Fields

| Field | Purpose |
|---|---|
| `id` | `tsk_…` |
| `businessId` | Owner; every task belongs to exactly one business |
| `queue` | Routing key: `outreach` / `classification` / `research` / `development` / `deployment` / `followup` |
| `type` | Discriminates the payload union |
| `status` | See above |
| `input` / `output` | Payload, and the result written only after validation, as JSON |
| `attempts` / `maxAttempts` | Incremented on **claim**, not on failure — a worker that dies mid-run still burns an attempt |
| `idempotencyKey` | Unique. Second enqueue with the same key is a no-op |
| `dependsOn` | Task ids that must have `succeeded` first |
| `priority` | Higher first |
| `availableAt` | Earliest eligible instant; also carries backoff and follow-up timers |
| `leaseOwner` | `<workerId>#<random token>` — the claim, and the proof of it |
| `leaseExpiresAt` | After this instant another worker may reclaim the task |
| `lastError` | `{ code, message, retryable, detail, at }` |
| `createdAt` / `completedAt` | |

`pipelineRunId` exists on the domain schema (`src/domain/task.ts`) but is not yet
a column; it lands with the pipeline-run service in a later phase.

---

## Task types

Split by who executes them. This is the core simplification over the plan's six
queues: **only two kinds of work are genuinely open-ended.**

### Deterministic — a script, never an agent

| Type | Does |
|---|---|
| `send_outreach` | Send the first message |
| `send_followup` | Send a timed follow-up |
| `send_preview` | Send the deployed URL |
| `classify_reply` | One LLM call with structured output |
| `deploy_site` | `vercel deploy`, check exit code |
| `reconcile_send` | Query the provider about an uncertain send |

### Agent — spawned, validated, discarded

| Type | Does |
|---|---|
| `research_business` | Writes `research/research.json`, `sources.json`, `notes.md` |
| `design_website` | Writes `design/design-spec.json`, `website-content.json` |
| `develop_website` | Customises the template inside its own workspace |

An agent task's `payload` carries an absolute `workspaceDir`. The agent may not
read or write outside it. Two agents for two businesses never touch the same
files, which is what makes parallel execution safe.

---

## Idempotency

Every enqueue path goes through `idempotencyKey`. The key encodes *the logical
work*, not the attempt:

```
outreach:{businessId}:{campaignId}
classification:{messageId}
research:{businessId}:{generationVersion}
development:{businessId}:{generationVersion}
deployment:{businessId}:{generationVersion}
```

Consequences:

- A worker crash that re-runs the enqueue produces no duplicate task.
- A duplicate webhook delivery for the same `messageId` classifies once.
- Regeneration is a *new* `generationVersion`, so it is legitimately new work.

**This is the only defence against double-sending a WhatsApp message.** It is
not optional, even in prototype mode.

---

## Claiming

The claim must be atomic or two workers will run the same task. Implemented in
`src/queues/drivers/sqlite.driver.ts` as a single statement:

```sql
UPDATE tasks
   SET status = 'claimed',
       lease_owner = :token,
       lease_expires_at = :expiresAt,
       attempts = attempts + 1
 WHERE id = (
   SELECT t.id
     FROM tasks t
    WHERE t.queue = :queue
      AND t.status = 'pending'
      AND t.available_at <= :now
      AND NOT EXISTS (
        SELECT 1
          FROM json_each(t.depends_on) d
          JOIN tasks dep ON dep.id = d.value
         WHERE dep.status <> 'succeeded'
      )
    ORDER BY t.priority DESC, t.created_at ASC
    LIMIT 1
 )
RETURNING *;
```

Zero rows returned ⇒ nothing eligible; the worker polls again. SQLite serialises
writers, so two workers cannot both claim the same row, and select-then-update is
one atomic statement rather than a read followed by a write.

`lease_owner` is `<workerId>#<random token>`. `complete`, `fail`, and `heartbeat`
all match on it, so a worker whose lease expired cannot overwrite the new owner's
result — it gets `false` / `'lost'` and must discard its work.

`reapExpiredLeases()` returns rows whose `lease_expires_at` has passed to
`pending`. The worker loop calls it before each poll, so a crashed process costs
at most one lease duration.

A file-based queue remains a valid alternative, but is not implemented — SQLite
already gives atomicity and inspectability in the store the rest of the app uses.
If one is added later, note that **`fs.rename` is not a lock on Windows**: libuv
uses `MoveFileEx` with `MOVEFILE_REPLACE_EXISTING`, so two workers can both
"win". Use `open(path, 'wx')` (fails with `EEXIST`) or `link(tmp, final)` then
`unlink(tmp)`.

---

## Retries

- Backoff is exponential with jitter, capped (suggested `30s · 2^n`, max 30 min).
- `error.retryable = false` forces `dead` immediately — a bad template path does
  not get better by waiting.
- `maxAttempts` default 3, hard ceiling 10.
- Build failures inside `develop_website` are *repair cycles*, not retries:
  `payload.repairAttempt` increments up to 3, then the task fails normally. This
  keeps "retry the same thing" and "try a different fix" separate.

---

## Dependencies

`dependsOn` expresses ordering without an implicit chain:

```
research_business(gen 1) → design_website(gen 1) → develop_website(gen 1) → deploy_site(gen 1) → send_preview(gen 1)
```

Each stage is enqueued only when the previous one succeeds — the state machine
drives that. `dependsOn` exists for the cases where several tasks are enqueued
at once and ordering must be enforced by the queue rather than by the service.

`isClaimable()` is a pure function so the eligibility rule is unit-testable
without a database.

---

## The rule that matters

> **An agent never reports success. A validator does.**

`develop_website` is `succeeded` only when the build exits 0 **and** the
template's validation command passes. `research_business` is `succeeded` only
when `research.json` parses and matches its schema. The agent's exit code is a
hint; the artifact is the verdict. The plan says this (§ "do not treat a zero
exit code as task success"); this schema is where it becomes enforceable.

---

## Mapping to the plan's outbox

The plan wants `events` + `outbox` + a dispatcher. For a single-node system the
transaction that changes `businesses.status` can insert the task row in the same
transaction — the task row *is* the outbox entry. One table, no dispatcher
process, same guarantee: no status change without its follow-up work, and no
work without the status change that caused it.

If the system ever becomes multi-node, add a real `outbox` table and a
dispatcher; the task contract does not change.
