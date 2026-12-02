/**
 * Direct AI provider factory.
 *
 * The only place a classification adapter is assembled. `server.ts` calls this
 * in production mode; simulation never reaches it.
 */

import type { Env } from '../../config/env.js';
import type { ClassificationProvider } from '../contracts.js';
import { DirectClassificationProvider } from './classification.provider.js';
import { resolveClassificationAIConfig } from './config.js';
import type { FetchLike } from './contracts.js';
import { OpenAICompatibleProvider, type AILogger } from './openai-compatible.provider.js';

export interface CreateClassificationProviderOptions {
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  logger?: AILogger;
}

export function createClassificationProvider(
  env: Env,
  options: CreateClassificationProviderOptions = {},
): ClassificationProvider {
  const { config, apiKey } = resolveClassificationAIConfig(env);
  const ai = new OpenAICompatibleProvider({
    config,
    apiKey,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  return new DirectClassificationProvider(ai);
}

export { DirectClassificationProvider } from './classification.provider.js';
export { OpenAICompatibleProvider } from './openai-compatible.provider.js';
export { resolveClassificationAIConfig } from './config.js';
export type {
  AIProviderConfig,
  DirectAIProvider,
  FetchLike,
  StructuredAIRequest,
  StructuredAIResult,
} from './contracts.js';
export { AIProviderError } from './contracts.js';
