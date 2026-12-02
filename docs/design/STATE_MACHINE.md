# Lifecycle state machine

> Fills the gap in the implementation plan: §5.4 requires a "central validated
> transition service" but never lists the valid transitions.

**Source of truth:** [`src/domain/lifecycle.ts`](../../src/domain/lifecycle.ts).
This document explains it; the code decides it. If they disagree, the code wins
and this file is a bug.

---

## Why two machines

The plan implies one `businesses.status` field covering everything from import
to deployment. That collapses two different questions into one enum, and the
enum explodes: `research_queued`, `researching`, `research_failed`,
`research_complete`, `design_queued`, … ~35 values, most of them the same
"stage × outcome" pair.

Instead:

| Machine | Answers | Cardinality |
|---|---|---|
| **Business** | Where is this relationship? May we contact them? | one per business |
| **Pipeline run** | Where is this website generation? | one per generation |

A business is `in_pipeline` while its current run walks
`researching → designing → developing → deploying`. The plan's own idempotency
key `deployment:{businessId}:{generationVersion}` already assumes generations
exist, so this is not an invention — it is making the existing model explicit.

Consequence: **at most one non-terminal run per business.** A regeneration
creates a new run with `generationVersion + 1`.

---

## Business machine

```mermaid
stateDiagram-v2
    [*] --> imported
    imported --> outreach_pending: import.accepted
    imported --> suppressed: import.suppressed
    outreach_pending --> awaiting_response: outreach.sent
    outreach_pending --> outreach_failed: outreach.failed
    outreach_pending --> human_review: outreach.failed (attempts exhausted)
    outreach_failed --> outreach_pending: outreach.retry
    outreach_failed --> human_review: outreach.exhausted
    awaiting_response --> in_conversation: message.received
    awaiting_response --> follow_up_later: outreach.no_response
    in_conversation --> not_interested: classification = not_interested
    in_conversation --> human_review: ambiguous / call / low confidence
    in_conversation --> pipeline_pending: classification = interested
    in_conversation --> follow_up_later: classification = follow_up_later
    in_conversation --> awaiting_response: automated_reply / other
    follow_up_later --> outreach_pending: followup.due
    pipeline_pending --> in_pipeline: pipeline.started
    in_pipeline --> deployed: pipeline.deployed
    in_pipeline --> human_review: pipeline.failed
    deployed --> completed: followup.sent
    deployed --> in_conversation: message.received
    human_review --> closed: review.rejected
    human_review --> outreach_pending: review.approved
    human_review --> in_conversation: review.approved
    human_review --> pipeline_pending: review.approved
    human_review --> deployed: review.approved
    suppressed --> [*]
    not_interested --> [*]
    opted_out --> [*]
    completed --> [*]
    closed --> [*]
```

### States

| State | Meaning | Terminal |
|---|---|---|
| `imported` | Row validated and deduped; never contacted | |
| `suppressed` | Number already on the opt-out list at import | ✅ |
| `outreach_pending` | A send task exists | |
| `outreach_failed` | Send failed, attempts remain | |
| `awaiting_response` | Sent; response timer armed | |
| `in_conversation` | A reply arrived and is being classified | |
| `not_interested` | Declined | ✅ |
| `opted_out` | Asked us to stop; suppression written | ✅ |
| `follow_up_later` | Asked to be contacted later | |
| `pipeline_pending` | Interested; waiting for a run to start | |
| `in_pipeline` | A run is active | |
| `deployed` | Site live, preview sent | |
| `human_review` | Parked; `resumeState` records where to go back to | |
| `completed` | Done | ✅ |
| `closed` | Abandoned by a human | ✅ |

### Global transition

`optout.detected` fires from **any** non-terminal state and always wins,
writing a suppression record and cancelling pending tasks. It is implemented as
one branch in `applyBusinessEvent`, not as eleven table rows, so there is
exactly one code path that can mark someone as opted out.

---

## Pipeline run machine

```
queued ──run.claimed──> researching ──research.completed──> designing
                             │                                   │
                     research.failed                       design.failed
                             │                                   │
                             ▼                                   ▼
                     research_failed ──retry──> researching   design_failed ──retry──> designing
                             │
                     (attempts exhausted)
                             ▼
                          failed
```

Same shape for `developing` and `deploying`. Every stage has exactly three
outcomes: **advance**, **retry** (bounded by `maxStageAttempts`), or **fail**.
There is no "keep trying" state, which is the plan's "do not retry builds
forever" rule expressed structurally rather than as a comment.

`cancelled` is reachable from any non-terminal run status.

---

## Invariants

These are what make the machine worth having. Each one is checkable:

1. **Terminal means terminal.** No transition leaves a terminal business
   status. `validateMachines()` asserts this.
2. **No unreachable states, no dead ends.** Every non-terminal status is
   reachable from `imported` and has at least one exit.
3. **Status changes are atomic with their effects.** The status write and the
   task enqueue happen in one transaction. This is the plan's outbox pattern,
   collapsed into a single table (see `TASK_SCHEMA.md`).
4. **Suppression is checked at send time, not just at import.** A business may
   be suppressed after it was queued; the send worker re-checks before sending.
5. **`human_review` must record `resumeState`.** Without it the machine cannot
   leave the state, and `review.approved` has no destination.
6. **Agents never call this module.** Only application services do. An agent
   that could set a status could mark itself successful.
7. **One active run per business.** Enforced by a partial unique index, not by
   hope: `UNIQUE(business_id) WHERE status NOT IN ('deployed','failed','cancelled')`.

---

## Ordering semantics

Several transitions share a `(from, event)` pair — `classification.completed`
has five destinations. Guards are evaluated **in declaration order and the
first match wins**. That ordering is load-bearing:

```
not_interested → needsHuman → interested → follow_up_later → automated/other
```

`needsHuman` sits before `interested` on purpose: an `interested`
classification below `MIN_INTERESTED_CONFIDENCE` (0.6) is routed to a human
rather than straight into the pipeline. Moving a row changes behaviour, so the
table is ordered deliberately and `validateMachines()` should be extended to
assert the order of these five.

---

## Decisions to ratify

These were judgement calls, not derivations from the plan:

1. **`not_interested` is terminal for automation** but reopenable via
   `human_review`. Alternative: treat it as a 90-day cool-off.
2. **Design is a separate run stage**, following the plan's pre-design agent.
   Merging it into `developing` would remove one stage and one agent hop.
3. **Outreach attempts capped at 3** (`MAX_OUTREACH_ATTEMPTS`), then a human.
4. **Follow-up is a state, not a task.** `follow_up_later` is where the
   business waits; the timer lives in the task's `availableAt`.
5. **`deployed → in_conversation`** — the business replies to the preview link.
   Easy to forget, and it is the most likely real-world path after deployment.
