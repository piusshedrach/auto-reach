import { ConfigError } from '../config/env.js';
import {
  ProviderModeMismatchError,
  type ProviderBundle,
  type ProviderMode,
} from './contracts.js';
import { SimulatedAgentRunner } from './simulation/simulated-agent.runner.js';
import { SimulatedClassificationProvider } from './simulation/simulated-classifier.provider.js';
import { SimulatedDeploymentProvider } from './simulation/simulated-deployment.provider.js';
import { SimulatedWhatsAppProvider } from './simulation/simulated-whatsapp.provider.js';

export interface CreateProvidersOptions {
  mode: ProviderMode;
  clock?: () => Date;
  /** Real adapters, supplied by later phases. Never mixed with simulation. */
  production?: ProviderBundle;
}

export function createSimulatedProviders(clock?: () => Date): ProviderBundle {
  return {
    mode: 'simulation',
    messaging: new SimulatedWhatsAppProvider({ clock }),
    classification: new SimulatedClassificationProvider(),
    deployment: new SimulatedDeploymentProvider(),
    agentRunner: new SimulatedAgentRunner({ clock }),
  };
}

/**
 * The one place a provider is chosen. Workflow services receive a bundle and
 * never inspect `mode`; the defensive check below guarantees a simulation run
 * cannot reach a real adapter and a production run cannot silently use a
 * simulated one (plan §8.1).
 */
export function createProviders(options: CreateProvidersOptions): ProviderBundle {
  if (options.mode === 'simulation') {
    const bundle = createSimulatedProviders(options.clock);
    assertProviderBundle(bundle, 'simulation');
    return bundle;
  }

  if (!options.production) {
    throw new ConfigError([
      'APP_MODE=production requires real provider adapters. ' +
        'Simulated providers are not a fallback. Configure WhatsApp, classification, ' +
        'agent, and deployment adapters, or set APP_MODE=simulation.',
    ]);
  }

  assertProviderBundle(options.production, 'production');
  return options.production;
}

export function assertProviderBundle(bundle: ProviderBundle, expected: ProviderMode): void {
  if (bundle.mode !== expected) {
    throw new ProviderModeMismatchError(
      `Provider bundle mode '${bundle.mode}' does not match application mode '${expected}'`,
    );
  }

  const providers = [
    bundle.messaging,
    bundle.classification,
    bundle.deployment,
    bundle.agentRunner,
  ] as const;

  for (const provider of providers) {
    if (provider.meta.mode !== expected) {
      throw new ProviderModeMismatchError(
        `Provider '${provider.meta.name}' is '${provider.meta.mode}' but the application is '${expected}'`,
      );
    }
    if (expected === 'simulation' && !provider.meta.simulated) {
      throw new ProviderModeMismatchError(
        `Simulation mode requires simulated providers; '${provider.meta.name}' is not marked simulated`,
      );
    }
    if (expected === 'production' && provider.meta.simulated) {
      throw new ProviderModeMismatchError(
        `Production mode refuses simulated provider '${provider.meta.name}'`,
      );
    }
  }
}
