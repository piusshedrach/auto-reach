import { describe, expect, it } from 'vitest';
import { ProcessSupervisor } from '../../../src/providers/agents/supervisor.js';

const supervisor = new ProcessSupervisor();
const node = process.execPath;

function script(source: string): string[] {
  return ['-e', source];
}

describe('ProcessSupervisor', () => {
  it('captures stdout lines and the exit code', async () => {
    const lines: string[] = [];
    const running = supervisor.start({
      command: node,
      args: script("console.log('one'); console.log('two');"),
      cwd: process.cwd(),
      timeoutMs: 10_000,
      onStdoutLine: (line) => lines.push(line),
    });

    const outcome = await running.outcome;

    expect(outcome.exitCode).toBe(0);
    expect(outcome.timedOut).toBe(false);
    expect(outcome.cancelled).toBe(false);
    expect(lines).toEqual(['one', 'two']);
    expect(outcome.stdoutTail).toContain('two');
  });

  it('reports a non-zero exit code as data, not as success', async () => {
    const running = supervisor.start({
      command: node,
      args: script("console.error('boom'); process.exit(3);"),
      cwd: process.cwd(),
      timeoutMs: 10_000,
    });

    const outcome = await running.outcome;

    expect(outcome.exitCode).toBe(3);
    expect(outcome.stderrTail).toContain('boom');
  });

  it('terminates a process that exceeds its timeout', async () => {
    const running = supervisor.start({
      command: node,
      args: script('setTimeout(() => {}, 60_000);'),
      cwd: process.cwd(),
      timeoutMs: 300,
    });

    const outcome = await running.outcome;

    expect(outcome.timedOut).toBe(true);
    expect(outcome.durationMs).toBeLessThan(20_000);
  });

  it('cancels a running process', async () => {
    const running = supervisor.start({
      command: node,
      args: script("console.log('started'); setTimeout(() => {}, 60_000);"),
      cwd: process.cwd(),
      timeoutMs: 60_000,
    });

    running.cancel();
    const outcome = await running.outcome;

    expect(outcome.cancelled).toBe(true);
  });

  it('reports a missing executable without throwing', async () => {
    const running = supervisor.start({
      command: 'definitely-not-a-real-executable-xyz',
      args: [],
      cwd: process.cwd(),
      timeoutMs: 5_000,
    });

    const outcome = await running.outcome;

    expect(outcome.exitCode).toBeNull();
    expect(outcome.stderrTail.length).toBeGreaterThan(0);
  });
});
