/**
 * Minimal MCP client for the Munim desktop-automation server.
 *
 * Munim is the only component that can drive a windowed TUI on Windows, and it
 * speaks MCP over stdio. This file contains the JSON-RPC plumbing and nothing
 * about Freebuff: the runner decides which tools to call, so the transport can
 * be swapped without touching the workflow.
 *
 * The client is deliberately narrow. It exposes `callText`, because every tool
 * the runner uses (`get_app_state`, `click`, `type_text`, `press_key`) returns
 * text content, and a screenshot would be an image this process never needs.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { ConfigError } from '../../config/env.js';
import { resolveExecutable } from './supervisor.js';

export interface MunimClient {
  initialize(): Promise<void>;
  /** Call one tool and return its text content. Throws on a tool error. */
  callText(tool: string, args: Record<string, unknown>): Promise<string>;
  close(): void;
}

export type MunimClientFactory = (executable: string) => Promise<MunimClient>;

interface Pending {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_CALL_TIMEOUT_MS = 20_000;

export function createMunimClient(
  executable: string,
  options: { callTimeoutMs?: number } = {},
): Promise<MunimClient> {
  const resolved = resolveExecutable(executable);
  if (!resolved) {
    return Promise.reject(
      new ConfigError([
        `MUNIM_EXECUTABLE: '${executable}' was not found on PATH. ` +
          'Set MUNIM_EXECUTABLE to the full path of munim-computer-use.exe.',
      ]),
    );
  }

  const child = spawn(resolved, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  return Promise.resolve(new StdioMunimClient(child, options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS));
}

class StdioMunimClient implements MunimClient {
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  constructor(
    private readonly child: ChildProcess,
    private readonly callTimeoutMs: number,
  ) {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.setEncoding('utf8');
    // Munim writes progress chatter to stderr. Keeping it out of stdout parsing
    // is the point; it is not an error channel.
    child.stderr?.on('data', () => undefined);
    child.on('exit', () => this.failAll(new Error('Munim MCP server exited')));
    child.on('error', (error) => this.failAll(error));
  }

  initialize(): Promise<void> {
    return this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'auto-reach', version: '1.0.0' },
    }).then(() => {
      this.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
    });
  }

  async callText(tool: string, args: Record<string, unknown>): Promise<string> {
    const raw = await this.request('tools/call', { name: tool, arguments: args });
    const result = JSON.parse(raw) as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    };
    const text = (result.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n');
    if (result.isError) throw new Error(text || `Munim tool '${tool}' failed`);
    return text;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error('Munim client closed'));
    this.child.kill();
  }

  private request(method: string, params: Record<string, unknown>): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Munim client is closed'));
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Munim did not answer '${method}' within ${this.callTimeoutMs} ms`));
      }, this.callTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private write(message: Record<string, unknown>): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length > 0) this.onLine(line);
      index = this.buffer.indexOf('\n');
    }
  }

  private onLine(line: string): void {
    let message: {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(new Error(message.error.message ?? 'MCP error'));
      return;
    }
    pending.resolve(JSON.stringify(message.result ?? {}));
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
