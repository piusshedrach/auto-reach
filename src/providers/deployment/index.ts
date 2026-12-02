import { ConfigError, type Env } from '../../config/env.js';
import type { DeploymentProvider } from '../contracts.js';
import {
  VercelDeploymentProvider,
  type VercelDeploymentOptions,
  type VercelFetch,
  type VercelLogger,
} from './vercel.provider.js';

export {
  VercelDeploymentProvider,
  type VercelDeploymentOptions,
  type VercelFetch,
  type VercelLogger,
  type VercelResponse,
  type VercelTarget,
} from './vercel.provider.js';

export interface CreateDeploymentProviderOptions {
  fetchImpl?: VercelFetch;
  logger?: VercelLogger;
  /** Test seam; production uses `setTimeout`. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Build the deployment adapter selected by `DEPLOYMENT_PROVIDER`.
 *
 * Construction is inert — no network call, no project created. A missing token
 * is a `ConfigError` at boot rather than a failed deployment minutes later.
 */
export function createDeploymentProvider(
  config: Env,
  options: CreateDeploymentProviderOptions = {},
): DeploymentProvider {
  const provider = maybeCreateDeploymentProvider(config, options);
  if (!provider) {
    throw new ConfigError([
      'DEPLOYMENT_PROVIDER is not set. Set DEPLOYMENT_PROVIDER=vercel and VERCEL_TOKEN, ' +
        'or run with APP_MODE=simulation.',
    ]);
  }
  return provider;
}

/**
 * `undefined` when no provider is configured, so the production bundle check can
 * report every missing adapter at once. A configured-but-broken provider still
 * throws here.
 */
export function maybeCreateDeploymentProvider(
  config: Env,
  options: CreateDeploymentProviderOptions = {},
): DeploymentProvider | undefined {
  if (!config.DEPLOYMENT_PROVIDER) return undefined;

  if (config.DEPLOYMENT_PROVIDER === 'vercel') {
    if (!config.VERCEL_TOKEN) {
      throw new ConfigError([
        'DEPLOYMENT_PROVIDER=vercel requires VERCEL_TOKEN (Vercel dashboard → ' +
          'Account Settings → Tokens).',
      ]);
    }

    const vercel: VercelDeploymentOptions = {
      token: config.VERCEL_TOKEN,
      teamId: config.VERCEL_TEAM_ID ?? null,
      target: config.VERCEL_TARGET,
      timeoutMs: config.DEPLOYMENT_TIMEOUT_MS,
      pollIntervalMs: config.DEPLOYMENT_POLL_INTERVAL_MS,
      requestTimeoutMs: config.DEPLOYMENT_REQUEST_TIMEOUT_MS,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
      ...(options.now ? { now: options.now } : {}),
    };

    return new VercelDeploymentProvider(vercel);
  }

  // Unreachable through validated config; kept for callers that build one by hand.
  throw new ConfigError([
    `DEPLOYMENT_PROVIDER: unknown provider '${String(config.DEPLOYMENT_PROVIDER)}'. ` +
      'Known providers: vercel.',
  ]);
}
