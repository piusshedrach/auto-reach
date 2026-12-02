import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../../../src/config/env.js';
import {
  FreebuffAgentRunner,
  FREEBUFF_TASK_FILE,
  detectPromptInterface,
  probeFreebuff,
} from '../../../src/providers/agents/freebuff.runner.js';
import {
  AgentProviderRegistry,
  createAgentRunner,
  createDefaultAgentRegistry,
} from '../../../src/providers/agents/registry.js';
import type { SpawnOutcome, SpawnSpec } from '../../../src/providers/agents/supervisor.js';
import type { AgentExecutionRequest, AgentProgressEvent } from '../../../src/providers/contracts.js';

const HELP_WITH_PRINT = `
Usage: freebuff [options] [prompt...]
Options:
  --print          Print the response and exit
  --cwd <dir>      Working directory
`;

const HELP_INTERACTIVE_ONLY = `
Usage: freebuff [options] [command]
Arguments:
  command   Command to run: login, or doctor
Options:
  --continue [conversation-id]  Continue from a previous conversation
`;

function outcomeOf(overrides: Partial<SpawnOutcome> = {}): SpawnOutcome {
  return {
    pid: 4321,
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    durationMs: 5,
    stdoutTail: '',
    stderrTail: '',
    ...overrides,
  };
}

class FakeSupervisor {
  readonly runs: SpawnSpec[] = [];
  private resolveOutcome: ((outcome: SpawnOutcome) => void) | null = null;
  cancelled = false;

  constructor(private outcome: SpawnOutcome = outcomeOf()) {}

  start(spec: SpawnSpec): {
    pid: number | null;
    outcome: Promise<SpawnOutcome>;
    cancel: (reason?: string) => void;
  } {
    this.runs.push(spec);
    spec.onStdoutLine?.('working on it');

    const outcome = new Promise<SpawnOutcome>((resolve) => {
      this.resolveOutcome = resolve;
    });
    // Resolve on the next macrotask so a test can observe the pending state.
    setTimeout(() => this.resolve(), 0);

    return {
      pid: 4321,
      outcome,
      cancel: () => {
        this.cancelled = true;
        this.resolve(outcomeOf({ exitCode: null, cancelled: true }));
      },
    };
  }

  private resolve(next?: SpawnOutcome): void {
    this.resolveOutcome?.(next ?? this.outcome);
  }
}

function requestFixture(workspace: string): AgentExecutionRequest {
  return {
    executionId: 'exec_1',
    taskId: 'task_1',
    businessId: 'biz_1',
    agentRole: 'research',
    instructions: 'Research the business and write research-package.json.',
    workspace: { root: workspace, workingDirectory: join(workspace, 'research') },
    context: { knownFacts: { name: 'Acme Dental' } },
    callback: { baseUrl: 'http://127.0.0.1:3000', token: 'secret-token' },
    timeoutMs: 5_000,
  };
}

const capabilities = (promptInterface: 'flag' | 'positional' | 'none') => async () => ({
  executable: 'C:/fake/freebuff.cmd',
  version: '0.2.38',
  promptInterface,
  detail: 'test',
});

const workspaces: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'auto-reach-agent-'));
  workspaces.push(dir);
  return dir;
}

afterEach(() => {
  while (workspaces.length > 0) {
    const dir = workspaces.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('detectPromptInterface', () => {
  it('recognises a --print flag', () => {
    expect(detectPromptInterface(HELP_WITH_PRINT)).toBe('flag');
  });

  it('recognises a positional prompt', () => {
    expect(detectPromptInterface(HELP_WITH_PRINT.replace('  --print          Print the response and exit\n', ''))).toBe(
      'positional',
    );
  });

  it('reports an interactive-only CLI', () => {
    expect(detectPromptInterface(HELP_INTERACTIVE_ONLY)).toBe('none');
  });
});

describe('probeFreebuff', () => {
  it('reports the version and the prompt interface it found', async () => {
    const supervisor = {
      start: (spec: SpawnSpec) => ({
        pid: 1,
        outcome: Promise.resolve(
          outcomeOf({
            stdoutTail: spec.args[0] === '--version' ? '0.2.38\n' : HELP_WITH_PRINT,
          }),
        ),
        cancel: () => {},
      }),
    };

    const result = await probeFreebuff('freebuff', supervisor);

    expect(result.version).toBe('0.2.38');
    expect(result.promptInterface).toBe('flag');
  });

  it('fails clearly when the executable is not installed', async () => {
    await expect(probeFreebuff('definitely-not-installed-xyz')).rejects.toBeInstanceOf(ConfigError);
  });
});

describe('FreebuffAgentRunner', () => {
  it('refuses to spawn an interactive-only CLI', async () => {
    const supervisor = new FakeSupervisor();
    const runner = new FreebuffAgentRunner({
      executable: 'freebuff',
      timeoutMs: 1_000,
      supervisor,
      probe: capabilities('none'),
    });

    await expect(
      runner.execute(requestFixture(tempWorkspace()), { onProgress: () => {} }),
    ).rejects.toThrow(/accepts no prompt without a terminal/);

    expect(supervisor.runs).toHaveLength(0);
  });

  it('writes the task file and passes a headless prompt', async () => {
    const workspace = tempWorkspace();
    const supervisor = new FakeSupervisor();
    const runner = new FreebuffAgentRunner({
      executable: 'freebuff',
      timeoutMs: 1_000,
      supervisor,
      probe: capabilities('flag'),
    });
    const events: AgentProgressEvent[] = [];

    const result = await runner.execute(requestFixture(workspace), {
      onProgress: (event) => {
        events.push(event);
      },
    });

    const taskFile = readFileSync(join(workspace, 'research', FREEBUFF_TASK_FILE), 'utf8');
    expect(taskFile).toContain('Research the business');
    expect(taskFile).toContain('Acme Dental');

    const run = supervisor.runs[0];
    expect(run?.args).toContain('--print');
    expect(run?.args).toContain(join(workspace, 'research'));
    expect(run?.cwd).toBe(join(workspace, 'research'));

    expect(result.status).toBe('completed');
    expect(events.some((event) => event.message.includes('agent started'))).toBe(true);
    expect(events.some((event) => event.message.includes('working on it'))).toBe(true);
  });

  it('reports a timeout as a timed-out execution', async () => {
    const runner = new FreebuffAgentRunner({
      executable: 'freebuff',
      timeoutMs: 1_000,
      supervisor: new FakeSupervisor(outcomeOf({ exitCode: null, timedOut: true })),
      probe: capabilities('flag'),
    });

    const result = await runner.execute(requestFixture(tempWorkspace()), { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('timeout');
  });

  it('reports a non-zero exit as a failure, never as completion', async () => {
    const runner = new FreebuffAgentRunner({
      executable: 'freebuff',
      timeoutMs: 1_000,
      supervisor: new FakeSupervisor(
        outcomeOf({ exitCode: 1, stderrTail: 'permission denied' }),
      ),
      probe: capabilities('flag'),
    });

    const result = await runner.execute(requestFixture(tempWorkspace()), { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('process_failed');
    expect(result.error?.message).toContain('permission denied');
  });

  it('cancels the running process for its execution id', async () => {
    const supervisor = new FakeSupervisor();
    const runner = new FreebuffAgentRunner({
      executable: 'freebuff',
      timeoutMs: 60_000,
      supervisor,
      probe: capabilities('flag'),
    });

    const pending = runner.execute(requestFixture(tempWorkspace()), { onProgress: () => {} });
    await runner.cancel('exec_1');
    const result = await pending;

    expect(supervisor.cancelled).toBe(true);
    expect(result.error?.code).toBe('cancelled');
  });
});

describe('agent provider registry', () => {
  it('builds the configured provider', () => {
    const runner = createAgentRunner(parseEnv({ NODE_ENV: 'test', AGENT_PROVIDER: 'freebuff' }), {
      supervisor: new FakeSupervisor(),
      probe: capabilities('flag'),
    });

    expect(runner?.meta.name).toBe('freebuff');
    expect(runner?.meta.simulated).toBe(false);
  });

  it('returns undefined when no provider is configured', () => {
    expect(createAgentRunner(parseEnv({ NODE_ENV: 'test' }))).toBeUndefined();
  });

  it('rejects an unknown provider with the known names', () => {
    const registry = createDefaultAgentRegistry();
    const env = parseEnv({ NODE_ENV: 'test', AGENT_PROVIDER: 'freebuff' });

    expect(() => registry.create('openai-agents', {
      provider: 'freebuff',
      executable: 'freebuff',
      munimExecutable: null,
      sessionRoot: null,
      timeoutMs: 1_000,
      startupTimeoutMs: 90_000,
      settleMs: 45_000,
      retryIntervalMs: 20_000,
      roles: {
        research: { role: 'research', model: null, modelEnv: 'RESEARCH_MODEL' },
        design: { role: 'design', model: null, modelEnv: 'PREDESIGN_MODEL' },
        development: { role: 'development', model: null, modelEnv: 'DEVELOPMENT_MODEL' },
      },
    })).toThrow(ConfigError);

    expect(registry.names()).toEqual(['freebuff', 'freebuff-gui']);
    expect(env.AGENT_PROVIDER).toBe('freebuff');
  });

  it('registers additional providers without changing callers', () => {
    const registry = new AgentProviderRegistry();
    registry.register('stub', () => ({
      meta: { name: 'stub', mode: 'production', simulated: false },
      execute: async (request) => ({ executionId: request.executionId, status: 'completed' }),
      cancel: async () => {},
    }));

    expect(registry.has('stub')).toBe(true);
    expect(registry.names()).toEqual(['stub']);
  });
});
