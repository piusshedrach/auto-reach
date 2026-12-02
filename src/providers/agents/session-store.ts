/**
 * Reads Freebuff's on-disk chat store.
 *
 * The interactive TUI exposes no completion callback and no machine-readable
 * screen, so the only honest signal that a turn ended is what Freebuff itself
 * writes: `chat-messages.json` (with `isComplete` on the assistant message) and
 * `log.jsonl` (`"Main prompt finished"`). Both live in a per-launch chat
 * directory, which also makes correlation possible: a TUI started for one
 * execution creates its own directory, so two concurrent runs cannot read each
 * other's results.
 *
 * This is a read-only boundary. Nothing in the runner writes to the store.
 */

import { readdir, open, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';

export interface ChatMessage {
  variant: 'user' | 'ai';
  text: string;
  /** Assistant messages only: Freebuff marks a finished turn. */
  complete: boolean;
}

export interface ChatSnapshot {
  dir: string;
  messages: ChatMessage[];
  /** `log.jsonl` recorded the end of the turn. */
  finished: boolean;
}

export interface SessionStore {
  /** Chat directories for one working directory, oldest first by name. */
  listChatDirs(workingDirectory: string): Promise<string[]>;
  readChat(dir: string): Promise<ChatSnapshot>;
}

const LOG_TAIL_BYTES = 128 * 1024;

export function defaultSessionRoot(): string {
  return join(homedir(), '.config', 'manicode', 'projects');
}

export class FileSessionStore implements SessionStore {
  constructor(private readonly root: string = defaultSessionRoot()) {}

  async listChatDirs(workingDirectory: string): Promise<string[]> {
    const chatsDir = join(this.root, basename(workingDirectory), 'chats');
    try {
      const entries = await readdir(chatsDir, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(chatsDir, entry.name))
        .sort();
    } catch {
      return [];
    }
  }

  async readChat(dir: string): Promise<ChatSnapshot> {
    return {
      dir,
      messages: await readMessages(dir),
      finished: await hasFinishedLine(dir),
    };
  }
}

async function readMessages(dir: string): Promise<ChatMessage[]> {
  let raw: string;
  try {
    raw = await readFile(join(dir, 'chat-messages.json'), 'utf8');
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A partially written file is expected while a turn is running; the next
    // poll reads a complete one.
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((entry): ChatMessage[] => {
    if (entry === null || typeof entry !== 'object') return [];
    const record = entry as {
      variant?: unknown;
      content?: unknown;
      blocks?: unknown;
      isComplete?: unknown;
    };
    if (record.variant !== 'user' && record.variant !== 'ai') return [];
    const text = messageText(record);
    return [{
      variant: record.variant,
      text,
      complete: record.variant === 'ai' && record.isComplete === true,
    }];
  });
}

function messageText(record: { content?: unknown; blocks?: unknown }): string {
  // Freebuff stores an assistant turn as several text blocks: reasoning first,
  // the answer last. Only the last block is the message the operator sees, so
  // taking the whole list would put the reasoning in the summary.
  if (Array.isArray(record.blocks)) {
    const texts = record.blocks.flatMap((block): string[] => {
      if (block === null || typeof block !== 'object') return [];
      const typed = block as { type?: unknown; content?: unknown };
      return typed.type === 'text' && typeof typed.content === 'string' ? [typed.content] : [];
    });
    if (texts.length > 0) return texts[texts.length - 1] ?? '';
  }
  return typeof record.content === 'string' ? record.content : '';
}

async function hasFinishedLine(dir: string): Promise<boolean> {
  const tail = await readTail(join(dir, 'log.jsonl'), LOG_TAIL_BYTES);
  if (tail.length === 0) return false;

  for (const line of tail.split('\n')) {
    if (!line.includes('Main prompt finished')) continue;
    try {
      const parsed = JSON.parse(line) as { msg?: unknown };
      if (parsed.msg === 'Main prompt finished') return true;
    } catch {
      // The first line of a tail read is usually partial; ignore it.
    }
  }
  return false;
}

async function readTail(path: string, limit: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - limit);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}
