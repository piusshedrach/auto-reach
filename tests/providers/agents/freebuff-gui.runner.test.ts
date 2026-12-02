import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../../../src/config/env.js';
import {
  FreebuffGuiAgentRunner,
  matchTextArea,
  promptMarker,
  type TuiLauncher,
  type TuiProcess,
} from '../../../src/providers/agents/freebuff-gui.runner.js';
import type { MunimClient } from '../../../src/providers/agents/munim.client.js';
import { createAgentRunner } from '../../../src/providers/agents/registry.js';
import {
  FileSessionStore,
  type ChatMessage,
  type ChatSnapshot,
  type SessionStore,
} from '../../../src/providers/agents/session-store.js';
import type { AgentExecutionRequest } from '../../../src/providers/contracts.js';

const IS_WINDOWS = process.platform === 'win32';

const workspaces: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'auto-reach-gui-'));
  workspaces.push(dir);
  return dir;
}

afterEach(() => {
  while (workspaces.length > 0) {
    const dir = workspaces.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function requestFixture(workspace: string, overrides: Partial<AgentExecutionRequest> = {}): AgentExecutionRequest {
  return {
    executionId: 'exec_gui_1',
    taskId: 'task_1',
    businessId: 'biz_1',
    agentRole: 'research',
    instructions: 'Research the business and write research-package.json.',
    workspace: { root: workspace, workingDirectory: join(workspace, 'research') },
    context: { knownFacts: { name: 'Acme Dental' } },
    callback: { baseUrl: 'http://127.0.0.1:3000', token: 'secret-token' },
    timeoutMs: 2_000,
    ...overrides,
  };
}

class FakeMunim implements MunimClient {
  readonly calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  state: () => string = () => 'Window\n  [e5] Document "Text Area"';
  onPressReturn: (() => void) | null = null;
  closed = false;

  async initialize(): Promise<void> {}

  async callText(tool: string, args: Record<string, unknown>): Promise<string> {
    this.calls.push({ tool, args });
    if (tool === 'get_app_state') return this.state();
    if (tool === 'press_key' && args.key === 'return') this.onPressReturn?.();
    return 'ok';
  }

  close(): void {
    this.closed = true;
  }

  count(tool: string): number {
    return this.calls.filter((call) => call.tool === tool).length;
  }
}

class FakeStore implements SessionStore {
  private readonly order: string[] = [];
  private readonly chats = new Map<string, { messages: ChatMessage[]; finished: boolean }>();

  addDir(dir: string): void {
    if (this.chats.has(dir)) return;
    this.order.push(dir);
    this.chats.set(dir, { messages: [], finished: false });
  }

  async listChatDirs(): Promise<string[]> {
    return [...this.order];
  }

  async readChat(dir: string): Promise<ChatSnapshot> {
    const chat = this.chats.get(dir);
    if (!chat) throw new Error(`unknown chat ${dir}`);
    return { dir, messages: chat.messages.map((message) => ({ ...message })), finished: chat.finished };
  }

  submit(dir: string, text: string): void {
    this.chats.get(dir)?.messages.push({ variant: 'user', text, complete: false });
  }

  finish(dir: string, text: string): void {
    const chat = this.chats.get(dir);
    if (!chat) return;
    chat.messages.push({ variant: 'ai', text, complete: true });
    chat.finished = true;
  }

  count(dir: string): number {
    return this.chats.get(dir)?.messages.length ?? 0;
  }
}

class FakeLauncher implements TuiLauncher {
  launches = 0;
  kills = 0;
  readonly pid = 4321;
  onLaunch: ((workingDirectory: string) => void) | null = null;
  private resolveExit: ((code: number | null) => void) | null = null;

  async launch(input: { executable: string; workingDirectory: string }): Promise<TuiProcess> {
    this.launches += 1;
    this.onLaunch?.(input.workingDirectory);
    const exited = new Promise<number | null>((resolve) => {
      this.resolveExit = resolve;
    });
    return {
      pid: this.pid,
      kill: () => {
        this.kills += 1;
      },
      exited,
    };
  }

  closeWindow(): void {
    this.resolveExit?.(0);
  }
}

interface Harness {
  runner: FreebuffGuiAgentRunner;
  store: FakeStore;
  launcher: FakeLauncher;
  munim: FakeMunim;
  request: AgentExecutionRequest;
  chatDir: string;
}

function harness(options: {
  timeoutMs?: number;
  startupTimeoutMs?: number;
  state?: () => string;
  onPressReturn?: (context: { chatDir: string; prompt: string }) => void;
} = {}): Harness {
  const workspace = tempWorkspace();
  const request = requestFixture(workspace, {
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  const chatDir = join(request.workspace.workingDirectory, 'chats', '2026-11-30T16-00-00.000Z');

  const store = new FakeStore();
  const launcher = new FakeLauncher();
  const munim = new FakeMunim();
  launcher.onLaunch = () => store.addDir(chatDir);
  if (options.state) munim.state = options.state;

  const runner = new FreebuffGuiAgentRunner({
    executable: 'freebuff',
    munimExecutable: 'C:/tools/munim-computer-use.exe',
    timeoutMs: options.timeoutMs ?? 2_000,
    startupTimeoutMs: options.startupTimeoutMs ?? 1_000,
    pollMs: 5,
    settleMs: 0,
    retryIntervalMs: 50,
    launcher,
    mcpFactory: async () => munim,
    store,
  });

  if (options.onPressReturn) {
    const handler = options.onPressReturn;
    munim.onPressReturn = () => {
      const typed = munim.calls.find((call) => call.tool === 'type_text');
      handler({ chatDir, prompt: String(typed?.args.text ?? '') });
    };
  }

  return { runner, store, launcher, munim, request, chatDir };
}

describe.skipIf(!IS_WINDOWS)('FreebuffGuiAgentRunner', () => {
  it('opens the TUI, focuses the text area, submits, and reads the finished turn', async () => {
    const harnessed = harness({
      onPressReturn: ({ chatDir, prompt }) => {
        harnessed.store.submit(chatDir, prompt);
        harnessed.store.finish(chatDir, 'READY');
      },
    });
    const { runner, request, store, launcher, munim, chatDir } = harnessed;

    const result = await runner.execute(request, { onProgress: () => {} });

    expect(result.status).toBe('completed');
    expect(result.output?.assistantText).toBe('READY');
    expect(result.summary).toContain('READY');

    // The text area is clicked before typing: type_text goes to the focused
    // control, and without the click it can land in another window.
    const tools = munim.calls.map((call) => call.tool);
    expect(tools).toContain('get_app_state');
    expect(tools.indexOf('click')).toBeLessThan(tools.indexOf('type_text'));
    expect(tools).toContain('press_key');

    const click = munim.calls.find((call) => call.tool === 'click');
    expect(click?.args.element_id).toBe('e5');

    const typed = munim.calls.find((call) => call.tool === 'type_text');
    expect(String(typed?.args.text)).toContain('freebuff-task.md');
    expect(String(typed?.args.text)).toContain(promptMarker(request.executionId));

    expect(launcher.launches).toBe(1);
    expect(launcher.kills).toBe(1);
    expect(store.count(chatDir)).toBe(2);

    const taskFile = join(request.workspace.workingDirectory, '.freebuff-task.md');
    expect(existsSync(taskFile)).toBe(true);
    expect(readFileSync(taskFile, 'utf8')).toContain('Research the business');
  });

  it('waits for the window to expose a text area', async () => {
    let reads = 0;
    const harnessed = harness({
      state: () => {
        reads += 1;
        return reads < 3 ? 'Window\n  TitleBar' : 'Window\n  [e9] Document "Text Area"';
      },
      onPressReturn: ({ chatDir, prompt }) => {
        harnessed.store.submit(chatDir, prompt);
        harnessed.store.finish(chatDir, 'done');
      },
    });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('completed');
    expect(harnessed.munim.count('get_app_state')).toBeGreaterThanOrEqual(3);
    expect(harnessed.munim.calls.find((call) => call.tool === 'click')?.args.element_id).toBe('e9');
  });

  it('retypes the prompt when an early attempt is lost', async () => {
    let presses = 0;
    const harnessed = harness({
      onPressReturn: ({ chatDir, prompt }) => {
        presses += 1;
        if (presses < 2) return; // first attempt landed on the splash screen
        harnessed.store.submit(chatDir, prompt);
        harnessed.store.finish(chatDir, 'done on retry');
      },
    });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('completed');
    expect(result.output?.assistantText).toBe('done on retry');
    expect(harnessed.munim.count('type_text')).toBe(2);
    expect(harnessed.munim.count('click')).toBe(2);
    // The retry clears the box before typing so the prompt is not duplicated.
    const clears = harnessed.munim.calls.filter(
      (call) => call.tool === 'press_key' && call.args.key === 'a' &&
        Array.isArray(call.args.modifiers) && call.args.modifiers.includes('ctrl'),
    );
    expect(clears).toHaveLength(1);
  });

  it('fails precisely when the window has no text area', async () => {
    const harnessed = harness({
      startupTimeoutMs: 150,
      state: () => 'Window\n  TitleBar',
    });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('tui_not_ready');
    expect(harnessed.munim.count('type_text')).toBe(0);
    expect(harnessed.launcher.kills).toBe(1);
  });

  it('fails when the prompt never reaches the chat store', async () => {
    const harnessed = harness({ timeoutMs: 250, startupTimeoutMs: 150 });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('prompt_not_submitted');
    expect(harnessed.launcher.kills).toBe(1);
  });

  it('fails on timeout when the turn never finishes', async () => {
    const harnessed = harness({
      timeoutMs: 250,
      startupTimeoutMs: 150,
      onPressReturn: ({ chatDir, prompt }) => {
        harnessed.store.submit(chatDir, prompt);
      },
    });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('timeout');
    expect(harnessed.launcher.kills).toBe(1);
  });

  it('cancellation stops the wait and closes the window', async () => {
    const harnessed = harness({
      timeoutMs: 5_000,
      startupTimeoutMs: 500,
      onPressReturn: ({ chatDir, prompt }) => {
        harnessed.store.submit(chatDir, prompt);
      },
    });

    const pending = harnessed.runner.execute(harnessed.request, { onProgress: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await harnessed.runner.cancel(harnessed.request.executionId);
    const result = await pending;

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('cancelled');
    expect(harnessed.launcher.kills).toBeGreaterThanOrEqual(1);
  });

  it('fails when the window closes before the turn ends', async () => {
    const harnessed = harness({
      timeoutMs: 5_000,
      onPressReturn: ({ chatDir, prompt }) => {
        harnessed.store.submit(chatDir, prompt);
        setTimeout(() => harnessed.launcher.closeWindow(), 10);
      },
    });

    const result = await harnessed.runner.execute(harnessed.request, { onProgress: () => {} });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('tui_closed');
  });
});

describe('GUI helpers', () => {
  it('finds the console text area and ignores other documents', () => {
    expect(matchTextArea('Window\n  [e5] Document "Text Area"')).toBe('e5');
    expect(matchTextArea('Window\n  [e2] Document "Output"')).toBeNull();
  });

  it('derives a short, unique marker from the execution id', () => {
    expect(promptMarker('exec_abcdef1234567890')).toBe('refef1234567890');
    expect(promptMarker('exec_1')).toBe('refexec1');
  });
});

describe('agent provider registry', () => {
  it('builds freebuff-gui when configured with a Munim executable', () => {
    const runner = createAgentRunner(parseEnv({
      NODE_ENV: 'test',
      AGENT_PROVIDER: 'freebuff-gui',
      MUNIM_EXECUTABLE: 'C:/tools/munim-computer-use.exe',
    }));

    expect(runner?.meta.name).toBe('freebuff-gui');
    expect(runner?.meta.simulated).toBe(false);
  });

  it('refuses to build freebuff-gui without MUNIM_EXECUTABLE', () => {
    expect(() => createAgentRunner(parseEnv({
      NODE_ENV: 'test',
      AGENT_PROVIDER: 'freebuff-gui',
    }))).toThrow(ConfigError);
  });
});

describe('FileSessionStore', () => {
  it('reads messages and the finished marker from a chat directory', async () => {
    const root = tempWorkspace();
    const chats = join(root, 'my-project', 'chats', '2026-11-30T16-00-00.000Z');
    mkdirSync(chats, { recursive: true });
    writeFileSync(join(chats, 'chat-messages.json'), JSON.stringify([
      { variant: 'mode-divider', content: '' },
      { variant: 'user', content: 'do the task' },
      {
        variant: 'ai',
        content: '',
        blocks: [
          { type: 'text', content: 'thinking' },
          { type: 'text', content: 'final answer' },
        ],
        isComplete: true,
      },
    ]));
    writeFileSync(join(chats, 'log.jsonl'), [
      JSON.stringify({ msg: 'prompt started' }),
      JSON.stringify({ msg: 'Main prompt finished' }),
    ].join('\n'));

    const store = new FileSessionStore(root);
    const dirs = await store.listChatDirs(join(root, 'my-project'));
    expect(dirs).toEqual([chats]);

    const snapshot = await store.readChat(chats);
    expect(snapshot.finished).toBe(true);
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[1]).toEqual({ variant: 'ai', text: 'final answer', complete: true });
  });

  it('returns an empty list when the project has no chats yet', async () => {
    const store = new FileSessionStore(tempWorkspace());
    expect(await store.listChatDirs(join(tmpdir(), 'nothing-here'))).toEqual([]);
  });
});
