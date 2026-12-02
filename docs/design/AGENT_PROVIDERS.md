# Agent providers (Phase 6)

How the application launches an external agent for the research, design, and
development stages, and how a different agent runtime is substituted without
touching the workflow.

## The boundary

`src/providers/contracts.ts` defines the only surface a workflow service sees:

```ts
interface AgentRunner {
  readonly meta: ProviderMeta;
  execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult>;
  cancel(executionId: string): Promise<void>;
}
```

`workers/processors.ts` starts an execution through `AgentExecutionService`,
hands the request to whichever runner is configured, then submits the returned
result back through `complete()`. The runner never advances the pipeline by
itself: the artifact validator decides, and only then does the stage move
(D-27, plan §10.10).

Roles (`research`, `design`, `development`) are logical. They are not providers,
and no provider name appears in a workflow stage.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `AGENT_PROVIDER` | unset | `freebuff`, `freebuff-gui`, or unset for no agent provider. Unset means production cannot boot. |
| `FREEBUFF_EXECUTABLE` | `freebuff` | Executable on `PATH`, or a full path. |
| `MUNIM_EXECUTABLE` | unset | Munim MCP server; required by `freebuff-gui`. |
| `FREEBUFF_SESSION_ROOT` | `~/.config/manicode/projects` | Override for Freebuff's per-project chat store. |
| `AGENT_TIMEOUT_MS` | `300000` | Ceiling for one execution. |
| `AGENT_STARTUP_TIMEOUT_MS` | `90000` | How long the GUI may take to expose its text area. |
| `AGENT_GUI_SETTLE_MS` | `30000` | Splash/fingerprint/ad settling time before the first keystroke. |
| `AGENT_GUI_RETRY_MS` | `20000` | One submission attempt; the prompt is retyped if it has not landed. |
| `RESEARCH_MODEL` | unset | Model for the research role. |
| `PREDESIGN_MODEL` | unset | Model for the design role. |
| `DEVELOPMENT_MODEL` | unset | Model for the development role. |

Models are per role, so two roles can use different models on the same provider
(plan §10.1).

## Registry

`AgentProviderRegistry` maps a provider name to a factory:

```ts
registry.register('freebuff', (config, deps) => new FreebuffAgentRunner({ ... }));
registry.register('freebuff-gui', (config, deps) => new FreebuffGuiAgentRunner({ ... }));
registry.create('freebuff', config);   // unknown name → ConfigError listing known names
```

`createAgentRunner(env)` returns `undefined` when `AGENT_PROVIDER` is unset, so
production assembly reports the missing adapter by name instead of booting with
a runner that cannot execute. An unknown provider is a `ConfigError`, never a
fallback (D-36).

Adding a provider is one `register()` call. No caller changes.

## Process supervisor

`ProcessSupervisor` (`src/providers/agents/supervisor.ts`) owns everything about
running a command:

- Working directory, an **allow-listed environment** (`BASELINE_ENV` plus what
  the adapter passes). An agent never inherits the operator's secrets.
- `stdout` / `stderr` capture with a bounded tail kept for error messages.
- Line callbacks, used to turn agent output into progress events.
- Exit code and signal, recorded as data.
- Timeout that terminates the process tree.
- Explicit cancellation of the process tree.

Arguments are always an array. On Windows an npm `.cmd` shim is the one case
that needs `cmd.exe`; the command line is quoted by hand because `/s` strips the
outer quotes, and `C:\Users\Some Name\...` breaks otherwise. Nothing
user-authored reaches that command line: the instructions travel in a task file,
never in argv.

A zero exit code is **not** success. It is a completion candidate that the
artifact validator re-checks on disk.

## Freebuff adapter

`FreebuffAgentRunner` writes a task file, then starts the CLI:

1. **Probe** — `--version` and `--help` are run once and cached. The probe
   answers two questions: which executable was actually found, and whether it
   accepts a prompt without a terminal (a `--print` flag, or a `[prompt...]`
   positional).
2. **Task file** — `.freebuff-task.md` in the role's working directory, holding
   the execution id, role, instructions, and the context JSON.
3. **Start** — `freebuff --cwd <dir> --trust-agents <prompt>`, where the prompt
   is a fixed sentence pointing at the task file.
4. **Monitor** — every stdout line becomes a progress event (bounded); the
   supervisor enforces the timeout and owns cancellation.
5. **Map the outcome** — timeout → `timeout`, cancellation → `cancelled`,
   non-zero exit → `process_failed`, clean exit → `completed` (a candidate; the
   validator still runs).

### Headless limitation, measured

On this machine the probe reports:

```json
{
  "executable": "C:\\Users\\...\\AppData\\Roaming\\npm\\freebuff.cmd",
  "version": "0.2.38",
  "promptInterface": "none",
  "detail": "Usage: freebuff [options] [command]"
}
```

The Freebuff CLI has no headless prompt path (`freebuff#947`; a prompt parser is
proposed in `freebuff#1477`). This adapter therefore **refuses to start** and
raises a `ConfigError` naming the executable and version. It will not spawn an
interactive TUI and report a completion that never happened.

The moment a build accepts a prompt, the probe reports `flag` or `positional`
and the same adapter runs unchanged. A wrapper script that implements
`--help`, `--version`, `--cwd`, and a prompt argument works today without
touching this file — point `FREEBUFF_EXECUTABLE` at it.

## Freebuff GUI adapter (`freebuff-gui`)

A second, explicitly selected provider for the installed interactive-only CLI.
It is **not** a fallback: `freebuff` still refuses, and choosing the GUI path is
an operator decision recorded in `AGENT_PROVIDER`.

**Launch.** `Start-Process` starts `cmd /d /s /c <freebuff>` in a visible console.
A detached `spawn` from a windowless parent did not create a console that Munim
could see. The pid `Start-Process` reports is the console, and `list_apps` /
`get_app_state` accept exactly that pid.

**Drive.** The runner talks to the Munim MCP server
(`src/providers/agents/munim.client.ts`), a minimal JSON-RPC stdio client:

1. `activate_app` then poll `get_app_state` until the console exposes
   `[eN] Document "Text Area"`; without it the run fails with `tui_not_ready`.
2. `click` that element, then `type_text` with the same `element_id`. Typing only
   reaches a clicked control, never whatever window happens to be focused.
3. `press_key { key: 'return' }`.
4. Clear before a retry with `press_key { key: 'a', modifiers: ['ctrl'] }` then
   `Delete`. Munim treats `key: 'ctrl+a'` as a literal string and types `ctrl+`
   into the console, so combinations must use `modifiers`.

**Readiness and submission.** The splash screen, fingerprint and ad retries can
last tens of seconds, and keystrokes sent during them are silently discarded.
The runner waits `AGENT_GUI_SETTLE_MS`, then retries every
`AGENT_GUI_RETRY_MS`. The prompt counts as submitted only when a user message
containing the execution marker (`ref<executionId>`) appears in Freebuff's chat
store. The marker is also how one execution's chat is recognised if several
directories exist.

**Completion.** Freebuff writes its per-launch chat to
`<sessionRoot>/<workspace-basename>/chats/<timestamp>/`:

- `chat-messages.json` — assistant messages carry `isComplete`; the last text
  block is the answer (earlier blocks are reasoning).
- `log.jsonl` — `"Main prompt finished"` marks the end of the turn.

A finished turn is a completion candidate. `AgentExecutionService` still runs
the artifact validator before the pipeline advances.

**Cleanup.** `taskkill /pid <console> /t /f` closes the window and its children.
Freebuff can also survive as a headless `freebuff.exe` daemon with a broken
parent chain; the launcher snapshots `freebuff-live-<pid>.json` before starting
and kills only the instances created by this launch, so a pre-existing user
session is untouched.

**Error codes.** `tui_not_ready`, `chat_dir_missing` (no chat directory was
created), `prompt_not_submitted` (the marker never appeared), `timeout`
(submitted but never finished), `cancelled`, `tui_closed`.

**Limits.** Windows only; needs a logged-in interactive desktop, Munim, and a
window that will take focus. It steals focus while it types and is unsuitable
for a headless server. It exists because the CLI has no prompt interface; when
one lands, `freebuff` runs unchanged and this adapter can be retired.

**Live evidence (2026-12-01).** A trivial task was submitted end to end: the TUI
opened, the rendered `.freebuff-task.md` prompt was accepted, the store reported
`READY`, and the runner returned `completed` with no console or daemon left
behind. Warm starts accepted on the first attempt; cold starts took up to four.

## Task file and callbacks

Both Freebuff adapters write `.freebuff-task.md` into the working directory
before starting the agent. It contains the execution/task/business ids, role,
workspace, timeout, the role instructions, the context as JSON, and a
`## Callback` block.

The callback block gives the agent the only HTTP operations it may call:

```text
POST {baseUrl}/api/agent-executions/{id}/progress   {"message":"..."}
POST {baseUrl}/api/agent-executions/{id}/review     {"reason":"...","missingInformation":["..."]}
POST {baseUrl}/api/agent-executions/{id}/complete   {"status":"completed","artifacts":["..."]}
Authorization: Bearer {token}
```

The token is minted per execution, stored only as a hash, and scoped to that
execution. It is rendered into the task file, never logged and never included in
the reusable prompt template. An agent that cannot make HTTP requests can still
finish normally (the runner submits the result) or write
`research/review-request.json` to ask for a human decision.

## What is not implemented yet

- The MCP tool server (§10.9). `report_task_completion` and
  `request_human_review` are HTTP endpoints plus the research file fallback,
  not MCP tools.
- The review endpoint accepts research executions only (Phase 7). Design and
  development review is scheduled with the later stages.
- An OpenCode adapter (§10.5). It is a second `register()` call.
