/**
 * Production provider assembly.
 *
 * Every boundary now has a real adapter (WhatsApp, classification, agent
 * runner, Vercel deployment). This function still refuses to boot with a
 * partial bundle and names exactly what is missing, rather than either starting
 * with a simulated adapter or failing with a generic message.
 *
 * `createProvidersFromEnv` is the caller; it supplies the adapters configured in
 * the environment.
 */

import { ConfigError } from '../config/env.js';
import type {
  AgentRunner,
  ClassificationProvider,
  DeploymentProvider,
  MessagingProvider,
  ProviderBundle,
} from './contracts.js';
import { assertProviderBundle } from './registry.js';

export interface ProductionAdapterInput {
  messaging?: MessagingProvider;
  classification?: ClassificationProvider;
  deployment?: DeploymentProvider;
  agentRunner?: AgentRunner;
}

const MISSING_HINTS = {
  messaging: 'messaging (set WHATSAPP_PROVIDER=baileys)',
  classification: 'classification (set CLASSIFICATION_PROVIDER and its API key)',
  deployment: 'deployment (set DEPLOYMENT_PROVIDER=vercel and VERCEL_TOKEN)',
  agentRunner: 'agent runner (set AGENT_PROVIDER=freebuff)',
} as const;

export function createProductionProviders(input: ProductionAdapterInput): ProviderBundle {
  const missing: string[] = [];
  if (!input.messaging) missing.push(MISSING_HINTS.messaging);
  if (!input.classification) missing.push(MISSING_HINTS.classification);
  if (!input.deployment) missing.push(MISSING_HINTS.deployment);
  if (!input.agentRunner) missing.push(MISSING_HINTS.agentRunner);

  if (missing.length > 0) {
    throw new ConfigError([
      'APP_MODE=production requires a real adapter for every provider; ' +
        `missing: ${missing.join(', ')}. ` +
        'Simulated providers are not a production fallback (plan §8.1). ' +
        'Run with APP_MODE=simulation, or finish the phases that provide them.',
    ]);
  }

  const bundle: ProviderBundle = {
    mode: 'production',
    messaging: input.messaging!,
    classification: input.classification!,
    deployment: input.deployment!,
    agentRunner: input.agentRunner!,
  };

  assertProviderBundle(bundle, 'production');
  return bundle;
}
