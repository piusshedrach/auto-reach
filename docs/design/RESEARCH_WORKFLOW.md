# Research Workflow (Phase 7)

The research stage turns an interested business into a validated, source-backed
package that design can use. An agent investigates; the application owns the
decision.

## Flow

```
pipeline_pending
  └─ PipelineService.start
       ├─ lifecycle: pipeline.started  → business in_pipeline
       ├─ pipeline run: queued
       └─ task: research_business
            └─ research worker
                 ├─ ensureStageReady → researching
                 ├─ execution (provider = AGENT_PROVIDER)
                 ├─ agent writes research/research-package.json
                 │              research/notes.md
                 │              assets/{logo,facility,management,other}/
                 └─ completion
                      ├─ valid + complete → design task        (designing)
                      ├─ valid + partial  → research_review    (no task)
                      └─ invalid          → stage failure      (retry/fail)
```

## Artifact contract

Canonical package: `research/research-package.json` (`ARTIFACT_FILENAMES.research`).

| Field | Rule |
|---|---|
| `schemaVersion` | `1` |
| `businessId` | Must match the execution's business |
| `simulated`, `provider` | Must match the runtime (provenance check) |
| `summary` | 20–4000 characters |
| `facts` | name; category/city/website nullable |
| `website` | Official URL or `null` |
| `contact` | phone/email/address, each nullable |
| `services` | 0–30 `{name, description?}` |
| `brand` | tone; 0–8 `#rrggbb`; confidence `verified\|inferred\|unknown`; logo path or `null` |
| `sources` | At least one; each has `url`, `title`, `sourceType`, `retrievedAt`, `claimsSupported` (≥1), `notes`, `verificationStatus` |
| `assets` | 0–50; each `localPath` must exist on disk |
| `management` | 0–20 `{name, role?, sourceUrl?}` |
| `socialProfiles` | 0–20 `{platform, url}` |
| `verification` | `status: complete\|partial` and `missingInformation[]` |
| `recommendedSections` | 0–20 |

`research/notes.md` is mandatory and must contain at least 40 non-whitespace
characters. The logo path, when set, must exist on disk.

### Critical fields

A package advances automatically only when:

- `facts.category` is non-empty,
- `facts.city` is non-empty,
- `verification.status` is `complete`.

Everything else (colours, logo, website, services, management) may be missing.
Design has fallbacks; inventing a category or location does not (D-68).

## Completion outcomes

| Outcome | Execution | Pipeline run | Persisted research |
|---|---|---|---|
| Valid, complete | `completed` | `designing`; design task enqueued | `complete` |
| Valid, partial | `awaiting_review` | `research_review`; nothing enqueued | `partial` + gaps |
| Review request (HTTP or file) | `awaiting_review` | `research_review`; nothing enqueued | `partial` when a valid package exists |
| Invalid schema/assets/notes | `failed` | `research_failed` → retry/fail | none |
| Duplicate callback | `already_terminal` | unchanged | upserted once |

## Requesting review

An agent can ask for a human decision in either way:

**HTTP** (credentials are in `.freebuff-task.md`, not the prompt):

```http
POST /api/agent-executions/{executionId}/review
Authorization: Bearer {executionToken}
Content-Type: application/json

{ "reason": "conflicting logos", "missingInformation": ["official logo"] }
```

**File** (no HTTP required):

```json
{ "reason": "conflicting logos", "missingInformation": ["official logo"] }
```

written to `research/review-request.json`. An unparseable file still parks the
stage with a generic reason; a lost request is never ignored.

The execution token is minted when the execution starts, stored only as a
SHA-256 hash, and scoped to that execution.

## Operator decisions

```http
POST /api/pipeline-runs/{runId}/review
Content-Type: application/json

{ "decision": "approve" }                  // → designing, design task enqueued
{ "decision": "reject", "note": "reason" } // → failed, business human_review
```

Read paths:

- `GET /api/businesses/{businessId}/research` — latest package or `null`
- `GET /api/pipeline-runs/{runId}` — includes `research`, run, executions, tasks
- `GET /api/agent-executions/{executionId}` — execution detail and logs

Review is research-only in this phase; design/development review requests get a
`409` naming the role. Operator routes are unauthenticated like the rest of the
API (known issue #12).

## Persistence

`research_packages` (migration `0004_cultured_cyclops.sql`):

| Column | Meaning |
|---|---|
| `business_id`, `pipeline_run_id`, `execution_id` | Provenance |
| `status` | `complete` or `partial` |
| `provider`, `simulated` | Which runtime produced it |
| `artifact_path`, `notes_path` | Workspace-relative files |
| `package` | The validated JSON |
| `missing_information` | Gaps that parked the stage |
| `created_at`, `updated_at` | Timestamps |

Unique on `pipeline_run_id`: a replayed completion updates the row instead of
creating a second result.

## Configuration

- `AGENT_PROVIDER=freebuff-gui` (current attended Windows path).
- `AGENT_TIMEOUT_MS` (default 300 000) is the runner timeout.
- Agent queues use a 15-minute lease (D-64).
- `AGENT_CALLBACK_BASE_URL` defaults to `http://127.0.0.1:{PORT}`.

## Deliberate deviations

- **One package file, sources embedded (D-65).** The plan lists `research.json`
  and `sources.json`. A single file cannot drift from itself; each source still
  records type, claims, retrieval time, and verification notes.
- **Partial is recorded on research/execution, not the task (D-66).** The queue
  job ran; the research result is what is partial.
- **The worker still waits for the agent (D-64).** Plan §11.1 asks for a
  non-blocking worker. The current process-based runners need the worker to hold
  the child; detaching an agent host is scheduled for Phase 11.
- **No MCP tool server.** `report_task_completion` and `request_human_review`
  are HTTP endpoints plus the file fallback, not MCP tools.
