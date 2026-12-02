/**
 * Agent runtime configuration (plan §10.1).
 *
 * A logical role (`research`, `design`, `development`) is separate from the
 * provider that executes it. Swapping the provider is a configuration change:
 * no workflow service names a provider, and no provider names a workflow stage.
 */

import { ConfigError, type Env } from '../../config/env.js';
import type { AgentRole } from '../contracts.js';

export const AGENT_PROVIDER_NAMES = ['freebuff', 'freebuff-gui'] as const;
export type AgentProviderName = (typeof AGENT_PROVIDER_NAMES)[number];

export interface AgentRoleConfig {
  role: AgentRole;
  /** Model passed to the provider, when the provider accepts one. */
  model: string | null;
  /** Variable the model came from, so an error can name it. */
  modelEnv: string | null;
}

export interface AgentRuntimeConfig {
  provider: AgentProviderName;
  /** Executable name on `PATH`, or an absolute path. */
  executable: string;
  /** Munim desktop-automation server, used by `freebuff-gui` only. */
  munimExecutable: string | null;
  /** Override for Freebuff's chat store; `null` uses the default location. */
  sessionRoot: string | null;
  /** Ceiling for one execution. The execution manager stores its own deadline. */
  timeoutMs: number;
  /** How long the GUI may take to open, focus, and accept the prompt. */
  startupTimeoutMs: number;
  /** Splash/ad settling time before the first keystroke. */
  settleMs: number;
  /** One submission attempt before the prompt is retyped. */
  retryIntervalMs: number;
  roles: Record<AgentRole, AgentRoleConfig>;
}

const MODEL_ENV: Record<AgentRole, string> = {
  research: 'RESEARCH_MODEL',
  design: 'PREDESIGN_MODEL',
  development: 'DEVELOPMENT_MODEL',
};

export function resolveAgentRuntimeConfig(env: Env): AgentRuntimeConfig {
  const provider = env.AGENT_PROVIDER;
  if (!provider) {
    throw new ConfigError([
      'AGENT_PROVIDER: no agent provider is configured. ' +
        `Set AGENT_PROVIDER to one of: ${AGENT_PROVIDER_NAMES.join(', ')}.`,
    ]);
  }

  const roles = {} as Record<AgentRole, AgentRoleConfig>;
  for (const role of Object.keys(MODEL_ENV) as AgentRole[]) {
    const modelEnv = MODEL_ENV[role] as keyof Env;
    roles[role] = {
      role,
      model: (env[modelEnv] as string | undefined) ?? null,
      modelEnv,
    };
  }

  return {
    provider,
    executable: env.FREEBUFF_EXECUTABLE ?? 'freebuff',
    munimExecutable: env.MUNIM_EXECUTABLE ?? null,
    sessionRoot: env.FREEBUFF_SESSION_ROOT ?? null,
    timeoutMs: env.AGENT_TIMEOUT_MS,
    startupTimeoutMs: env.AGENT_STARTUP_TIMEOUT_MS,
    settleMs: env.AGENT_GUI_SETTLE_MS,
    retryIntervalMs: env.AGENT_GUI_RETRY_MS,
    roles,
  };
}
