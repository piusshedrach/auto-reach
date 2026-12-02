/**
 * Freebuff CLI agent provider (plan §10.5, applied to the Freebuff CLI).
 *
 * This adapter is the only file that knows how Freebuff is invoked. Replacing it
 * with another provider is a configuration change: the workflow services only
 * ever see `AgentRunner`.
 *
 * Two rules it will not break:
 *   - A zero exit code is not task success. The result is a *completion
 *     candidate*; `AgentExecutionService` validates the artifacts on disk before
 *     the pipeline advances (§10.10).
 *   - If the installed CLI cannot accept a prompt without a terminal, the
 *     adapter fails loudly at the point of use instead of spawning a TUI that
 *     waits forever. Inventing success here would be a silent lie.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError } from '../../config/env.js';
import type {
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentProgressEvent,
  AgentRunner,
  ProviderMeta,
} from '../contracts.js';
import { ProcessSupervisor, resolveExecutable, type SpawnOutcome } from './supervisor.js';

/** Task file written into the agent's working directory. */
export const FREEBUFF_TASK_FILE = '.freebuff-task.md';

const PROMPT_MAX_LINES = 200;

type PromptInterface = 'flag' | 'positional' | 'none';

export interface FreebuffCapabilities {
  /** Resolved path of the executable that was probed. */
  executable: string;
  version: string | null;
  promptInterface: PromptInterface;
  /** What the probe saw, for errors and logs. */
  detail: string;
}

export interface FreebuffRunnerOptions {
  executable: string;
  timeoutMs: number;
  supervisor?: Pick<ProcessSupervisor, 'start'>;
  /** Injectable so tests never spawn a real CLI. */
  probe?: (executable: string) => Promise<FreebuffCapabilities>;
  logger?: { warn: (context: Record<string, unknown>, message: string) => void };
}

interface ActiveRun {
  cancel: (reason?: string) => void;
}

export class FreebuffAgentRunner implements AgentRunner {
  readonly meta: ProviderMeta = {
    name: 'freebuff',
    mode: 'production',
    simulated: false,
  };

  private readonly supervisor: Pick<ProcessSupervisor, 'start'>;
  private readonly probe: (executable: string) => Promise<FreebuffCapabilities>;
  private capabilitiesPromise: Promise<FreebuffCapabilities> | null = null;
  private readonly active = new Map<string, ActiveRun>();
  /**
   * Cancellations that arrive before the process exists. The probe runs first,
   * so `cancel()` can legitimately be called while no child has been spawned.
   * Dropping those would let a cancelled execution keep running.
   */
  private readonly cancelled = new Set<string>();

  constructor(private readonly options: FreebuffRunnerOptions) {
    this.supervisor = options.supervisor ?? new ProcessSupervisor();
    this.probe = options.probe ?? ((executable) => probeFreebuff(executable));
  }

  async execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult> {
    const capabilities = await this.capabilities();
    assertPromptInterface(capabilities);

    const workingDirectory = request.workspace.workingDirectory;
    mkdirSync(workingDirectory, { recursive: true });
    const taskFile = join(workingDirectory, FREEBUFF_TASK_FILE);
    writeFileSync(taskFile, renderTaskFile(request), 'utf8');

    const prompt =
      `Read ${FREEBUFF_TASK_FILE} in the current directory and complete the task it describes. ` +
      'Work only inside this directory. Do not claim success: the orchestrator validates the artifacts.';

    const args = [
      '--cwd',
      workingDirectory,
      '--trust-agents',
      ...(capabilities.promptInterface === 'flag' ? ['--print', prompt] : [prompt]),
    ];

    await hooks.onProgress({
      message: `freebuff ${request.agentRole} agent started`,
      payload: {
        provider: this.meta.name,
        executable: capabilities.executable,
        version: capabilities.version,
        executionId: request.executionId,
      },
    });

    let reported = 0;
    const report = (line: string): void => {
      if (reported >= PROMPT_MAX_LINES) return;
      reported += 1;
      const message = line.trim();
      if (message.length === 0) return;
      void hooks.onProgress({
        message: message.slice(0, 500),
        payload: { provider: this.meta.name, stream: 'stdout' },
      });
    };

    const running = this.supervisor.start({
      command: capabilities.executable,
      args,
      cwd: workingDirectory,
      timeoutMs: request.timeoutMs || this.options.timeoutMs,
      env: {
        // The agent needs no application secret: its task file carries the
        // business context, and it can reach nothing else.
        FREEBUFF_TASK: request.taskId,
      },
      onStdoutLine: report,
      onStderrLine: (line) => this.options.logger?.warn(
        { executionId: request.executionId },
        `freebuff stderr: ${line.slice(0, 300)}`,
      ),
    });

    this.active.set(request.executionId, running);
    // A cancel that arrived during the probe applies now that a process exists.
    if (this.cancelled.delete(request.executionId)) {
      running.cancel('cancelled before the process started');
    }

    let outcome: SpawnOutcome;
    try {
      outcome = await running.outcome;
    } finally {
      this.active.delete(request.executionId);
      this.cancelled.delete(request.executionId);
    }

    return toResult(request, outcome);
  }

  async cancel(executionId: string): Promise<void> {
    const running = this.active.get(executionId);
    if (running) {
      running.cancel('cancelled by the execution manager');
      return;
    }
    this.cancelled.add(executionId);
  }

  private capabilities(): Promise<FreebuffCapabilities> {
    this.capabilitiesPromise ??= this.probe(this.options.executable).catch((error: unknown) => {
      // A failed probe is retryable: the operator may fix PATH between runs.
      this.capabilitiesPromise = null;
      throw error;
    });
    return this.capabilitiesPromise;
  }
}

/**
 * Ask the CLI what it supports instead of assuming. The Freebuff CLI has had no
 * non-interactive prompt path, so a guessed invocation would hang on a TTY.
 */
export async function probeFreebuff(
  executable: string,
  supervisor: Pick<ProcessSupervisor, 'start'> = new ProcessSupervisor(),
): Promise<FreebuffCapabilities> {
  const resolved = resolveExecutable(executable);
  if (!resolved) {
    throw new ConfigError([
      `FREEBUFF_EXECUTABLE: '${executable}' was not found on PATH. ` +
        'Install the Freebuff CLI or set FREEBUFF_EXECUTABLE to its full path.',
    ]);
  }

  const versionRun = await supervisor.start({
    command: resolved,
    args: ['--version'],
    cwd: process.cwd(),
    timeoutMs: 20_000,
  }).outcome;

  const helpRun = await supervisor.start({
    command: resolved,
    args: ['--help'],
    cwd: process.cwd(),
    timeoutMs: 20_000,
  }).outcome;

  if (helpRun.timedOut) {
    throw new ConfigError([
      `FREEBUFF_EXECUTABLE: '${resolved}' did not answer --help within 20s. ` +
        'A CLI that waits for a terminal cannot be driven by the scheduler.',
    ]);
  }

  const help = helpRun.stdoutTail;
  const version = /\b(\d+\.\d+\.\d+)\b/.exec(versionRun.stdoutTail)?.[1] ?? null;
  const promptInterface = detectPromptInterface(help);

  return {
    executable: resolved,
    version,
    promptInterface,
    detail: promptInterface === 'none' ? firstLine(help) : `prompt=${promptInterface}`,
  };
}

export function detectPromptInterface(helpText: string): PromptInterface {
  if (/--print\b/.test(helpText)) return 'flag';
  if (/(^|\s)-p[, ]/.test(helpText)) return 'flag';
  if (/\[prompt\.\.\.\]/.test(helpText)) return 'positional';
  return 'none';
}

function assertPromptInterface(capabilities: FreebuffCapabilities): void {
  if (capabilities.promptInterface !== 'none') return;

  throw new ConfigError([
    `Freebuff CLI '${capabilities.executable}'` +
      `${capabilities.version ? ` (v${capabilities.version})` : ''} ` +
      'accepts no prompt without a terminal, so it cannot be driven by the scheduler. ' +
      'This adapter will not spawn an interactive TUI and pretend it ran a task. ' +
      'Fix: install a Freebuff build with a headless prompt interface ' +
      '(see freebuff#947 and freebuff#1477), or set FREEBUFF_EXECUTABLE to a wrapper ' +
      'that implements `--cwd`, `--help`, `--version` and a prompt argument. ' +
      'Until then, run with APP_MODE=simulation or choose another AGENT_PROVIDER.',
  ]);
}

export function renderTaskFile(request: AgentExecutionRequest): string {
  return [
    '# Assigned task',
    '',
    `- execution: ${request.executionId}`,
    `- task: ${request.taskId}`,
    `- business: ${request.businessId}`,
    `- role: ${request.agentRole}`,
    `- workspace: ${request.workspace.root}`,
    `- timeout: ${request.timeoutMs} ms`,
    '',
    '## Instructions',
    '',
    request.instructions,
    '',
    '## Context',
    '',
    '```json',
    JSON.stringify(request.context, null, 2),
    '```',
    '',
    '## Callback (only if you can make HTTP requests)',
    '',
    `- execution id: ${request.executionId}`,
    `- base URL: ${request.callback.baseUrl}`,
    `- bearer token: ${request.callback.token}`,
    '',
    'Send `Authorization: Bearer <token>` to:',
    '',
    `- \`POST ${request.callback.baseUrl}/api/agent-executions/${request.executionId}/progress\``,
    '  `{ "message": "..." }`',
    `- \`POST ${request.callback.baseUrl}/api/agent-executions/${request.executionId}/review\``,
    '  `{ "reason": "...", "missingInformation": ["..."] }`',
    `- \`POST ${request.callback.baseUrl}/api/agent-executions/${request.executionId}/complete\``,
    '  `{ "status": "completed", "artifacts": ["research/research-package.json"] }`',
    '',
    'The token is scoped to this execution; never use it anywhere else. If you',
    'cannot make HTTP requests, just finish the turn: the orchestrator submits',
    'on your behalf. To ask for a human decision without HTTP, write',
    '`research/review-request.json`.',
    '',
    '## Rules',
    '',
    '- Write your artifacts inside the working directory shown above.',
    '- Do not read files outside the workspace.',
    '- A zero exit code is not success. The orchestrator validates the artifacts.',
    '',
  ].join('\n');
}

function toResult(
  request: AgentExecutionRequest,
  outcome: SpawnOutcome,
): AgentExecutionResult {
  const base = {
    executionId: request.executionId,
    output: {
      provider: 'freebuff',
      pid: outcome.pid,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      durationMs: outcome.durationMs,
      stdoutTail: outcome.stdoutTail.slice(-4_000),
    },
  };

  if (outcome.timedOut) {
    return {
      ...base,
      status: 'failed',
      error: {
        code: 'timeout',
        message: `Agent exceeded its ${request.timeoutMs} ms timeout and was terminated`,
      },
    };
  }

  if (outcome.cancelled) {
    return {
      ...base,
      status: 'failed',
      error: { code: 'cancelled', message: 'Agent was cancelled' },
    };
  }

  if (outcome.exitCode === 0) {
    // Completion candidate only: the execution manager validates the artifacts.
    return {
      ...base,
      status: 'completed',
      summary: `Freebuff ${request.agentRole} process exited cleanly`,
    };
  }

  return {
    ...base,
    status: 'failed',
    error: {
      code: 'process_failed',
      message:
        `Agent process exited with ${outcome.exitCode ?? outcome.signal ?? 'no status'}` +
        (outcome.stderrTail ? `: ${outcome.stderrTail.slice(-1_000)}` : ''),
    },
  };
}

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
}
