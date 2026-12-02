/**
 * The one composition root for provider selection.
 *
 * Both entry points — the HTTP server and every worker process — must build the
 * exact same bundle, otherwise a deployment job could run with a simulated
 * deployment provider while the API reports production. This module is called
 * by both; nothing else assembles adapters.
 */

import type { Logger } from 'pino';
import { env as processEnv, type Env } from '../config/env.js';
import { createAgentRunner } from './agents/index.js';
import { createClassificationProvider } from './ai/index.js';
import type { ProviderBundle } from './contracts.js';
import { maybeCreateDeploymentProvider } from './deployment/index.js';
import { createProductionProviders } from './production.js';
import { createProviders } from './registry.js';
import { createBaileysProvider } from './whatsapp/index.js';

export interface ProvidersFromEnvOptions {
  /** Supplies a named child logger to each adapter. */
  logger?: (component: string) => Logger;
}

/**
 * Build the provider bundle for the configured application mode.
 *
 * Simulation returns simulated adapters only. Production builds real adapters —
 * construction is inert, so nothing connects or deploys until a job runs — and
 * throws a `ConfigError` naming every missing adapter instead of falling back.
 */
export function createProvidersFromEnv(
  config: Env = processEnv,
  options: ProvidersFromEnvOptions = {},
): ProviderBundle {
  if (config.APP_MODE === 'simulation') {
    return createProviders({ mode: 'simulation' });
  }

  const logger = options.logger;

  const messaging =
    config.WHATSAPP_PROVIDER === 'baileys'
      ? createBaileysProvider(config, logger ? { logger: logger('whatsapp') } : {})
      : undefined;

  // Reads the configured key once and throws a precise ConfigError when it is
  // absent, rather than letting the first reply fail at runtime.
  const classification = createClassificationProvider(config, {
    ...(logger ? { logger: logger('classification-ai') } : {}),
  });

  const agentRunner = createAgentRunner(config, {
    ...(logger ? { logger: logger('agent-runner') } : {}),
  });

  const deployment = maybeCreateDeploymentProvider(config, {
    ...(logger ? { logger: logger('vercel') } : {}),
  });

  return createProductionProviders({ messaging, classification, deployment, agentRunner });
}
