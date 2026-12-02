/**
 * Agent provider registry (plan §10.1, §10.3).
 *
 * Providers are registered by name and selected by configuration. Nothing in
 * the workflow names a provider, and an unknown name is a configuration error
 * with the known names in it — never a fallback to another provider.
 */

import { ConfigError, type Env } from '../../config/env.js';
import type { AgentRunner } from '../contracts.js';
import { resolveAgentRuntimeConfig, type AgentRuntimeConfig } from './config.js';
import { FreebuffGuiAgentRunner, type TuiLauncher } from './freebuff-gui.runner.js';
import { FreebuffAgentRunner, type FreebuffCapabilities } from './freebuff.runner.js';
import type { MunimClientFactory } from './munim.client.js';
import type { SessionStore } from './session-store.js';
import type { ProcessSupervisor } from './supervisor.js';

export interface AgentRunnerDeps {
  supervisor?: Pick<ProcessSupervisor, 'start'>;
  probe?: (executable: string) => Promise<FreebuffCapabilities>;
  launcher?: TuiLauncher;
  mcpFactory?: MunimClientFactory;
  store?: SessionStore;
  logger?: { warn: (context: Record<string, unknown>, message: string) => void };
}

export type AgentRunnerFactory = (
  config: AgentRuntimeConfig,
  deps: AgentRunnerDeps,
) => AgentRunner;

export class AgentProviderRegistry {
  private readonly factories = new Map<string, AgentRunnerFactory>();

  register(name: string, factory: AgentRunnerFactory): void {
    this.factories.set(name, factory);
  }

  names(): string[] {
    return [...this.factories.keys()].sort();
  }

  has(name: string): boolean {
    return this.factories.has(name);
  }

  create(name: string, config: AgentRuntimeConfig, deps: AgentRunnerDeps = {}): AgentRunner {
    const factory = this.factories.get(name);
    if (!factory) {
      throw new ConfigError([
        `AGENT_PROVIDER: unknown agent provider '${name}'. ` +
          `Registered providers: ${this.names().join(', ') || '(none)'}.`,
      ]);
    }
    return factory(config, deps);
  }
}

/** The providers that ship with this application. */
export function createDefaultAgentRegistry(): AgentProviderRegistry {
  const registry = new AgentProviderRegistry();
  registry.register('freebuff', (config, deps) => new FreebuffAgentRunner({
    executable: config.executable,
    timeoutMs: config.timeoutMs,
    ...(deps.supervisor ? { supervisor: deps.supervisor } : {}),
    ...(deps.probe ? { probe: deps.probe } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
  }));

  registry.register('freebuff-gui', (config, deps) => new FreebuffGuiAgentRunner({
    executable: config.executable,
    munimExecutable: config.munimExecutable ?? '',
    timeoutMs: config.timeoutMs,
    startupTimeoutMs: config.startupTimeoutMs,
    settleMs: config.settleMs,
    retryIntervalMs: config.retryIntervalMs,
    sessionRoot: config.sessionRoot,
    ...(deps.launcher ? { launcher: deps.launcher } : {}),
    ...(deps.mcpFactory ? { mcpFactory: deps.mcpFactory } : {}),
    ...(deps.store ? { store: deps.store } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
  }));
  return registry;
}

/**
 * Build the configured agent runner, or `undefined` when none is configured.
 *
 * `undefined` is deliberate: production assembly then reports the missing
 * adapter by name instead of booting with a runner that cannot execute.
 */
export function createAgentRunner(
  env: Env,
  deps: AgentRunnerDeps = {},
  registry: AgentProviderRegistry = createDefaultAgentRegistry(),
): AgentRunner | undefined {
  if (!env.AGENT_PROVIDER) return undefined;
  const config = resolveAgentRuntimeConfig(env);
  return registry.create(config.provider, config, deps);
}
