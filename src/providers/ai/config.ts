/**
 * AI provider configuration (plan §9.2).
 *
 * Secrets are read here and handed straight to the adapter. They are never
 * stored in the database, logged, or passed to an external agent.
 */

import { ConfigError, type Env } from '../../config/env.js';
import type { AIProviderConfig } from './contracts.js';

export interface ResolvedAIConfig {
  config: AIProviderConfig;
  apiKey: string;
}

const DEFAULTS: Record<
  string,
  { baseURL: string; model: string; apiKeyEnv: string }
> = {
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    apiKeyEnv: 'OPENROUTER_API_KEY',
  },
  openai: {
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
  },
};

function read(source: Env, key: string): string | undefined {
  return (source as unknown as Record<string, string | undefined>)[key];
}

/**
 * Pick the provider from `CLASSIFICATION_PROVIDER`, falling back to whichever
 * key is configured. An unknown provider name is allowed only with an explicit
 * base URL and model, so a typo cannot silently call the wrong endpoint.
 */
export function resolveClassificationAIConfig(source: Env): ResolvedAIConfig {
  const configured = source.CLASSIFICATION_PROVIDER?.trim().toLowerCase();
  const provider =
    configured ??
    (source.OPENROUTER_API_KEY ? 'openrouter' : source.OPENAI_API_KEY ? 'openai' : 'openai');

  const defaults = DEFAULTS[provider];

  const baseURL = source.CLASSIFICATION_BASE_URL?.replace(/\/+$/, '') ?? defaults?.baseURL;
  const model = source.CLASSIFICATION_MODEL ?? defaults?.model;
  const apiKeyEnv = defaults?.apiKeyEnv ?? 'OPENAI_API_KEY';

  const missing: string[] = [];
  if (!baseURL) missing.push('CLASSIFICATION_BASE_URL (required for an unknown provider)');
  if (!model) missing.push('CLASSIFICATION_MODEL (required for an unknown provider)');
  if (missing.length > 0) {
    throw new ConfigError([`classification AI provider '${provider}': ${missing.join(', ')}`]);
  }

  const apiKey = read(source, apiKeyEnv);
  if (!apiKey) {
    throw new ConfigError([
      `classification AI provider '${provider}' requires ${apiKeyEnv}. ` +
        'Set it in .env, or set APP_MODE=simulation to use the simulated classifier.',
    ]);
  }

  return {
    apiKey,
    config: {
      provider,
      model: model!,
      baseURL: baseURL!,
      apiKeyEnv,
      timeoutMs: source.CLASSIFICATION_TIMEOUT_MS,
      maxRetries: source.CLASSIFICATION_MAX_RETRIES,
    },
  };
}
