/**
 * Process supervision for CLI agent providers (plan §10.4).
 *
 * Everything about running an external command lives here: working directory,
 * an approved environment, output capture, exit codes, timeouts and
 * cancellation. A zero exit code is reported as an exit code and nothing more —
 * it is never treated as task success. Only the artifact validator decides that.
 *
 * Arguments are always passed as an array. Nothing is interpolated into a shell
 * command line, so a prompt containing quotes or newlines cannot change the
 * command that runs.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

const DEFAULT_TAIL_BYTES = 8_000;
const KILL_GRACE_MS = 5_000;

/**
 * Variables a CLI needs to start at all. Anything else the agent may see must
 * be passed explicitly, so an agent never inherits the operator's secrets.
 */
const BASELINE_ENV = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'PATHEXT',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
] as const;

export interface SpawnSpec {
  /** Executable name on `PATH`, or an absolute path. */
  command: string;
  args: string[];
  cwd: string;
  /** Extra variables for the child. Never merged from `process.env` wholesale. */
  env?: Record<string, string | undefined>;
  timeoutMs: number;
  /** How much of the tail of each stream to keep for error messages. */
  tailBytes?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface SpawnOutcome {
  pid: number | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
}

export interface RunningProcess {
  pid: number | null;
  outcome: Promise<SpawnOutcome>;
  /** Stop the process tree. Resolves the outcome with `cancelled: true`. */
  cancel: (reason?: string) => void;
}

/** Keeps the last `limit` characters of a stream. */
export class TailBuffer {
  private value = '';

  constructor(private readonly limit = DEFAULT_TAIL_BYTES) {}

  push(chunk: string): void {
    this.value += chunk;
    if (this.value.length > this.limit) {
      this.value = this.value.slice(-this.limit);
    }
  }

  toString(): string {
    return this.value;
  }
}

/** Splits a stream into lines without assuming the chunks align. */
export class LineBuffer {
  private pending = '';

  push(chunk: string, emit: (line: string) => void): void {
    this.pending += chunk;
    let index = this.pending.indexOf('\n');
    while (index !== -1) {
      const line = this.pending.slice(0, index).replace(/\r$/, '');
      this.pending = this.pending.slice(index + 1);
      if (line.length > 0) emit(line);
      index = this.pending.indexOf('\n');
    }
  }

  flush(emit: (line: string) => void): void {
    const line = this.pending.replace(/\r$/, '');
    this.pending = '';
    if (line.length > 0) emit(line);
  }
}

/**
 * Locate an executable without a shell. On Windows the npm shims are `.cmd`
 * files, so the extensions from `PATHEXT` are tried as well.
 */
export function resolveExecutable(
  command: string,
  pathValue: string | undefined = process.env.PATH,
): string | null {
  const candidates = executableCandidates(command);
  if (isAbsolute(command)) {
    return candidates.find((candidate) => isFile(candidate)) ?? null;
  }

  for (const directory of (pathValue ?? '').split(delimiter)) {
    if (directory.length === 0) continue;
    for (const candidate of candidates) {
      const full = join(directory, candidate);
      if (isFile(full)) return full;
    }
  }
  return null;
}

function executableCandidates(command: string): string[] {
  if (process.platform !== 'win32') return [command];
  if (/\.(cmd|bat|exe)$/i.test(command)) return [command];

  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((extension) => extension.length > 0);
  // Extensions first: npm installs both a POSIX shell script (`freebuff`) and a
  // `freebuff.cmd` shim, and only the shim can be spawned on Windows.
  return [...extensions.map((extension) => `${command}${extension.toLowerCase()}`), command];
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function approvedEnv(extra: Record<string, string | undefined> | undefined) {
  const env: Record<string, string> = {};
  for (const name of BASELINE_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

export class ProcessSupervisor {
  start(spec: SpawnSpec): RunningProcess {
    const startedAt = Date.now();
    const stdout = new TailBuffer(spec.tailBytes);
    const stderr = new TailBuffer(spec.tailBytes);
    const stdoutLines = new LineBuffer();
    const stderrLines = new LineBuffer();

    const child = spawnProcess(spec);

    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;

    const outcome = new Promise<SpawnOutcome>((resolve) => {
      const settle = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        if (grace) clearTimeout(grace);
        stdoutLines.flush((line) => spec.onStdoutLine?.(line));
        stderrLines.flush((line) => spec.onStderrLine?.(line));
        resolve({
          pid: child.pid ?? null,
          exitCode,
          signal,
          timedOut,
          cancelled,
          durationMs: Date.now() - startedAt,
          stdoutTail: stdout.toString(),
          stderrTail: stderr.toString(),
        });
      };

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdout.push(chunk);
        stdoutLines.push(chunk, (line) => spec.onStdoutLine?.(line));
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr.push(chunk);
        stderrLines.push(chunk, (line) => spec.onStderrLine?.(line));
      });

      child.on('error', (error) => {
        stderr.push(`${error.message}\n`);
        settle(null, null);
      });
      child.on('close', (code, signal) => settle(code, signal));

      timeout = setTimeout(() => {
        timedOut = true;
        terminate(child);
      }, spec.timeoutMs);
      // A command that exits immediately must not keep the process alive.
      timeout.unref?.();
    });

    const stop = (): void => {
      if (settled) return;
      cancelled = true;
      terminate(child);
      // If the tree refuses to die, stop waiting on it rather than leaking a
      // worker forever. The execution reaper still records the stale execution.
      grace = setTimeout(() => {
        if (!settled) child.kill('SIGKILL');
      }, KILL_GRACE_MS);
      grace.unref?.();
    };

    return { pid: child.pid ?? null, outcome, cancel: () => stop() };
  }
}

function spawnProcess(spec: SpawnSpec): ChildProcess {
  const command = resolveExecutable(spec.command) ?? spec.command;
  const options: SpawnOptions = {
    cwd: spec.cwd,
    env: approvedEnv(spec.env),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };

  // Node refuses to spawn a `.cmd` shim without a shell (CVE-2024-27980). Only
  // the shim goes through `cmd`, and the command line is quoted by hand: with
  // `/s`, cmd strips the outer pair of quotes, so an unquoted path containing a
  // space (`C:\Users\Some Name\...`) would be split.
  //
  // Nothing user-authored reaches this command line: arguments are flags and
  // workspace paths, and the task instructions travel in the task file. That is
  // what keeps cmd's metacharacter handling out of the threat model.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    const comSpec = process.env.ComSpec ?? 'cmd.exe';
    const line = `"${[command, ...spec.args].map(quoteForCmd).join(' ')}"`;
    return spawn(comSpec, ['/d', '/s', '/c', line], {
      ...options,
      windowsVerbatimArguments: true,
    });
  }

  return spawn(command, spec.args, { ...options, shell: false });
}

function quoteForCmd(value: string): string {
  if (value.length === 0) return '""';
  if (!/[\s"&|<>^()%!]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function terminate(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32' && child.pid) {
    // `child.kill()` only ends the shim, leaving the real agent running.
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }

  child.kill('SIGTERM');
}
