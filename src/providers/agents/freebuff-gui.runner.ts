/**
 * Freebuff GUI agent provider (plan §10.5/§10.10, for a CLI with no headless
 * prompt interface).
 *
 * The installed Freebuff CLI (0.2.38) only runs as an interactive TUI, so this
 * adapter launches that TUI, types the prompt with the Munim desktop-automation
 * server, and reads the result from Freebuff's own chat store. It is deliberately
 * separate from `freebuff`, which refuses to run an interactive CLI: choosing
 * this adapter is an explicit operator decision, not a fallback.
 *
 * The same two rules apply as everywhere else:
 *   - A finished turn is a *completion candidate*. The artifact validator decides
 *     whether the stage succeeded (§10.10).
 *   - When the TUI cannot be driven — no window, no text area, no submission —
 *     the runner fails with a precise code instead of guessing.
 *
 * Windows-only by construction: Munim drives Win32 accessibility trees.
 */

import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '../../config/env.js';
import type {
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentProgressEvent,
  AgentRunner,
  ProviderMeta,
} from '../contracts.js';
import { FREEBUFF_TASK_FILE, renderTaskFile } from './freebuff.runner.js';
import { createMunimClient, type MunimClient, type MunimClientFactory } from './munim.client.js';
import {
  FileSessionStore,
  defaultSessionRoot,
  type ChatSnapshot,
  type SessionStore,
} from './session-store.js';

export interface TuiProcess {
  pid: number;
  /** Close the window and its child processes. */
  kill: () => void;
  /** Resolves when the window closes, for any reason. */
  exited: Promise<number | null>;
}

export interface TuiLauncher {
  launch(input: { executable: string; workingDirectory: string }): Promise<TuiProcess>;
}

export interface FreebuffGuiRunnerOptions {
  executable: string;
  munimExecutable: string;
  timeoutMs: number;
  startupTimeoutMs: number;
  sessionRoot?: string | null;
  pollMs?: number;
  /**
   * How long to let the TUI finish its splash, fingerprint and ad screens
   * before the first keystroke. Input typed during startup is silently lost.
   */
  settleMs?: number;
  /** How long one submission attempt gets before the prompt is typed again. */
  retryIntervalMs?: number;
  launcher?: TuiLauncher;
  mcpFactory?: MunimClientFactory;
  store?: SessionStore;
  logger?: { warn: (context: Record<string, unknown>, message: string) => void };
}

interface ActiveRun {
  kill: () => void;
  cancelled: boolean;
}

export const FREEBUFF_GUI_PROVIDER = 'freebuff-gui';

export class FreebuffGuiAgentRunner implements AgentRunner {
  readonly meta: ProviderMeta = {
    name: FREEBUFF_GUI_PROVIDER,
    mode: 'production',
    simulated: false,
  };

  private readonly launcher: TuiLauncher;
  private readonly mcpFactory: MunimClientFactory;
  private readonly store: SessionStore;
  private readonly pollMs: number;
  private readonly settleMs: number;
  private readonly retryIntervalMs: number;
  private readonly active = new Map<string, ActiveRun>();

  constructor(private readonly options: FreebuffGuiRunnerOptions) {
    if (process.platform !== 'win32') {
      throw new ConfigError([
        `AGENT_PROVIDER=${FREEBUFF_GUI_PROVIDER}: the GUI runner drives Windows ` +
          'accessibility trees through Munim and only runs on Windows.',
      ]);
    }
    if (!options.munimExecutable) {
      throw new ConfigError([
        'MUNIM_EXECUTABLE: the freebuff-gui provider needs the Munim MCP server. ' +
          'Set MUNIM_EXECUTABLE to the full path of munim-computer-use.exe.',
      ]);
    }

    this.launcher = options.launcher ?? { launch: launchFreebuffTui };
    this.mcpFactory = options.mcpFactory ?? ((executable) => createMunimClient(executable));
    this.store = options.store ?? new FileSessionStore(
      options.sessionRoot ?? defaultSessionRoot(),
    );
    this.pollMs = options.pollMs ?? 500;
    this.settleMs = options.settleMs ?? 30_000;
    this.retryIntervalMs = options.retryIntervalMs ?? 20_000;
  }

  async execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult> {
    const workingDirectory = request.workspace.workingDirectory;
    mkdirSync(workingDirectory, { recursive: true });
    writeFileSync(join(workingDirectory, FREEBUFF_TASK_FILE), renderTaskFile(request), 'utf8');

    const marker = promptMarker(request.executionId);
    const prompt =
      `Read ${FREEBUFF_TASK_FILE} in the current directory and complete the task it describes. ` +
      'Work only inside this directory. Do not claim success: the orchestrator validates the ' +
      `artifacts. Task reference ${marker}.`;

    const timeoutMs = request.timeoutMs || this.options.timeoutMs;
    const overallDeadline = Date.now() + timeoutMs;
    const startupDeadline = Math.min(overallDeadline, Date.now() + this.options.startupTimeoutMs);

    const before = await this.store.listChatDirs(workingDirectory);
    const tui = await this.launcher.launch({
      executable: this.options.executable,
      workingDirectory,
    });

    const run: ActiveRun = { kill: tui.kill, cancelled: false };
    this.active.set(request.executionId, run);
    let client: MunimClient | undefined;

    try {
      await hooks.onProgress({
        message: `freebuff-gui ${request.agentRole} window opened`,
        payload: {
          provider: this.meta.name,
          pid: tui.pid,
          executionId: request.executionId,
        },
      });

      client = await this.connectMunim(tui, startupDeadline, run);
      const chatDir = await this.waitForChatDir(workingDirectory, before, startupDeadline, run);

      const snapshot = await this.drive(
        client,
        tui,
        chatDir,
        prompt,
        marker,
        overallDeadline,
        run,
        hooks,
      );
      const assistant = lastAssistantText(snapshot);

      return {
        executionId: request.executionId,
        status: 'completed',
        summary: assistant
          ? `Freebuff ${request.agentRole} turn finished: ${truncate(assistant, 500)}`
          : `Freebuff ${request.agentRole} turn finished`,
        output: {
          provider: this.meta.name,
          pid: tui.pid,
          chatDir,
          assistantText: assistant ? truncate(assistant, 4_000) : null,
        },
      };
    } catch (error) {
      return failure(request, tui.pid, error);
    } finally {
      client?.close();
      this.active.delete(request.executionId);
      // The TUI is an external window; leaving it open would strand a process
      // per execution and confuse the next run's window lookup.
      tui.kill();
    }
  }

  async cancel(executionId: string): Promise<void> {
    const run = this.active.get(executionId);
    if (!run) return;
    run.cancelled = true;
    run.kill();
  }

  /** Attach to the console and wait until its text area exists. */
  private async connectMunim(
    tui: TuiProcess,
    deadline: number,
    run: ActiveRun,
  ): Promise<MunimClient> {
    const client = await this.mcpFactory(this.options.munimExecutable);
    try {
      await client.initialize();
      await client.callText('activate_app', { app: String(tui.pid) }).catch(() => '');

      while (Date.now() < deadline) {
        if (run.cancelled) throw new RunnerError('cancelled', 'Agent was cancelled');
        try {
          const state = await client.callText('get_app_state', {
            app: String(tui.pid),
            max_elements: 60,
          });
          if (matchTextArea(state)) return client;
        } catch {
          // The window may not exist yet; keep polling until the deadline.
        }
        await sleep(this.pollMs);
      }
      throw new RunnerError(
        'tui_not_ready',
        'The Freebuff window did not expose a text area before the startup timeout',
      );
    } catch (error) {
      client.close();
      throw error;
    }
  }

  /**
   * Submit until the prompt is visible in the chat store, then wait for the turn.
   *
   * Typing during the splash screen is silently discarded, so a single blind
   * keystroke is not enough: the store is the only proof of submission, and the
   * runner retries until it sees the marker.
   */
  private async drive(
    client: MunimClient,
    tui: TuiProcess,
    chatDir: string,
    prompt: string,
    marker: string,
    deadline: number,
    run: ActiveRun,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<ChatSnapshot> {
    const firstAttemptAt = Date.now() + this.settleMs;
    let submitted = false;
    let attempts = 0;
    let closed = false;
    void tui.exited.then(() => {
      closed = true;
    });

    while (Date.now() < deadline) {
      assertRunning(run, deadline);
      if (closed) throw new RunnerError('tui_closed', 'The Freebuff window closed before the turn finished');

      let snapshot = await this.store.readChat(chatDir);
      submitted = hasMarker(snapshot, marker);

      if (!submitted && Date.now() >= firstAttemptAt) {
        await this.submitOnce(client, tui.pid, prompt, attempts > 0);
        attempts += 1;
      }

      // Give this attempt one retry interval to appear in the store.
      const attemptDeadline = Math.min(deadline, Date.now() + this.retryIntervalMs);
      while (!submitted && Date.now() < attemptDeadline) {
        if (closed) throw new RunnerError('tui_closed', 'The Freebuff window closed before the turn finished');
        await sleep(this.pollMs);
        snapshot = await this.store.readChat(chatDir);
        submitted = hasMarker(snapshot, marker);
      }

      if (!submitted) continue;

      await hooks.onProgress({
        message: 'freebuff-gui prompt accepted',
        payload: { provider: this.meta.name, pid: tui.pid, chatDir, attempts },
      });

      while (Date.now() < deadline) {
        assertRunning(run, deadline);
        if (closed) throw new RunnerError('tui_closed', 'The Freebuff window closed before the turn finished');
        snapshot = await this.store.readChat(chatDir);
        if (isFinished(snapshot)) return snapshot;
        await sleep(this.pollMs);
      }
      throw new RunnerError('timeout', `Freebuff did not finish the turn within ${deadline - firstAttemptAt} ms`);
    }

    throw new RunnerError(
      'prompt_not_submitted',
      'The prompt never appeared in Freebuff: the text area was not focused or the TUI did not accept it',
    );
  }

  /** One click, clear, type, Enter attempt. */
  private async submitOnce(
    client: MunimClient,
    pid: number,
    prompt: string,
    clearFirst: boolean,
  ): Promise<void> {
    const state = await client.callText('get_app_state', { app: String(pid), max_elements: 60 });
    const elementId = matchTextArea(state);
    if (elementId === null) {
      throw new RunnerError('tui_not_ready', 'The Freebuff window lost its text area');
    }

    // Click the element before typing: type_text targets the focused control,
    // and without this the text can land in whatever window the operator was
    // using. Munim refuses set_value on a console, so this is the supported path.
    await client.callText('click', { element_id: elementId });

    if (clearFirst) {
      // A previous attempt may have left text in the box. Select all with the
      // modifier field — `key: 'ctrl+a'` is invalid and types the literal text —
      // then delete, so a retry never appends a second copy of the prompt.
      await client.callText('press_key', { key: 'a', modifiers: ['ctrl'] }).catch(() => '');
      await client.callText('press_key', { key: 'delete' }).catch(() => '');
    }

    await client.callText('type_text', { element_id: elementId, text: prompt });
    await client.callText('press_key', { key: 'return' });
  }

  /** The TUI creates one chat directory per launch. */
  private async waitForChatDir(
    workingDirectory: string,
    before: string[],
    deadline: number,
    run: ActiveRun,
  ): Promise<string> {
    const known = new Set(before);
    while (Date.now() < deadline) {
      assertRunning(run, deadline);
      const dirs = await this.store.listChatDirs(workingDirectory);
      const created = dirs.find((dir) => !known.has(dir));
      if (created) return created;
      await sleep(this.pollMs);
    }
    throw new RunnerError(
      'chat_dir_missing',
      'Freebuff did not create a chat directory, so the prompt was never submitted',
    );
  }

}

function hasMarker(snapshot: ChatSnapshot, marker: string): boolean {
  return snapshot.messages.some(
    (message) => message.variant === 'user' && message.text.includes(marker),
  );
}

class RunnerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function assertRunning(run: ActiveRun, deadline: number): void {
  if (run.cancelled) throw new RunnerError('cancelled', 'Agent was cancelled');
  if (Date.now() >= deadline) {
    throw new RunnerError('timeout', 'Agent did not finish within its timeout');
  }
}

function isFinished(snapshot: ChatSnapshot): boolean {
  if (snapshot.finished) return true;
  const last = [...snapshot.messages].reverse().find((message) => message.variant === 'ai');
  return last?.complete === true && last.text.trim().length > 0;
}

function lastAssistantText(snapshot: ChatSnapshot): string | null {
  const last = [...snapshot.messages].reverse().find(
    (message) => message.variant === 'ai' && message.complete && message.text.trim().length > 0,
  );
  return last?.text ?? null;
}

/** `[e5] Document "Text Area"` — the console exposes exactly one focusable control. */
export function matchTextArea(state: string): string | null {
  const match = /\[(e\d+)\]\s+Document\s+"Text Area"/.exec(state);
  return match?.[1] ?? null;
}

export function promptMarker(executionId: string): string {
  const compact = executionId.replace(/[^A-Za-z0-9]/g, '');
  return `ref${compact.slice(-12)}`;
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

function failure(
  request: AgentExecutionRequest,
  pid: number | null,
  error: unknown,
): AgentExecutionResult {
  const code = error instanceof RunnerError ? error.code : 'runner_failed';
  const message = error instanceof Error ? error.message : String(error);
  return {
    executionId: request.executionId,
    status: 'failed',
    output: { provider: FREEBUFF_GUI_PROVIDER, pid },
    error: { code, message },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* Default launcher                                                    */
/* ------------------------------------------------------------------ */

/** Freebuff writes one live-session file per instance, named by pid. */
function liveSessionFiles(): string[] {
  try {
    return readdirSync(join(homedir(), '.config', 'manicode'))
      .filter((name) => /^freebuff-live-\d+\.json$/.test(name));
  } catch {
    return [];
  }
}

function liveSessionOwner(file: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(join(homedir(), '.config', 'manicode', file), 'utf8')) as {
      ownerPid?: unknown;
    };
    return typeof parsed.ownerPid === 'number' ? parsed.ownerPid : null;
  } catch {
    return null;
  }
}

/**
 * Start the TUI in its own console window.
 *
 * A detached `spawn` from a process without a console does not reliably create
 * a visible window, so the console is started through `Start-Process`, which
 * does. `Start-Process` returns the `cmd.exe` pid — the console — and that is
 * what `get_app_state` accepts.
 */
export async function launchFreebuffTui(input: {
  executable: string;
  workingDirectory: string;
}): Promise<TuiProcess> {
  if (process.platform !== 'win32') {
    throw new ConfigError(['freebuff-gui only runs on Windows']);
  }

  const sessionsBefore = new Set(liveSessionFiles());
  const script = [
    `$cmd = ${powerShellLiteral(quoteForCmd(input.executable))}`,
    `$p = Start-Process -FilePath $env:ComSpec -ArgumentList @('/d','/s','/c', $cmd) ` +
      `-WorkingDirectory ${powerShellLiteral(input.workingDirectory)} -WindowStyle Normal -PassThru`,
    'Write-Output $p.Id',
  ].join('\n');

  const pid = await new Promise<number>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 30_000 },
      (error, stdout) => {
        if (error) {
          reject(new RunnerError('launch_failed', `Could not start '${input.executable}': ${error.message}`));
          return;
        }
        const parsed = Number.parseInt(stdout.trim(), 10);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          reject(new RunnerError('launch_failed', `Start-Process did not report a pid: ${stdout.trim()}`));
          return;
        }
        resolve(parsed);
      },
    );
  });

  return {
    pid,
    exited: trackExit(pid),
    kill: () => {
      // The console owns the TUI; killing only the shell would strand Freebuff.
      spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      // Freebuff can relaunch its binary as a daemon whose parent chain is
      // broken by the time the console dies. New live-session files identify
      // exactly the instances this launch created, so nothing pre-existing is
      // touched. Killed immediately and again shortly after, in case the file
      // is written while the console is shutting down.
      const killNewSessions = (): void => {
        for (const file of liveSessionFiles()) {
          if (sessionsBefore.has(file)) continue;
          const owner = liveSessionOwner(file);
          if (owner === null || owner === process.pid) continue;
          spawn('taskkill', ['/pid', String(owner), '/t', '/f'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        }
      };
      killNewSessions();
      setTimeout(killNewSessions, 2_000);
    },
  };
}

/** Resolves when the console process is gone. Used to fail fast, not to poll. */
function trackExit(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { windowsHide: true }, (error, stdout) => {
        if (error) return;
        if (!stdout.includes(String(pid))) {
          clearInterval(timer);
          resolve(null);
        }
      });
    }, 2_000);
    timer.unref?.();
  });
}

function powerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function quoteForCmd(value: string): string {
  return /[\s"&|<>^()%!]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
