/**
 * Real classification provider (plan §9.3).
 *
 * This adapter only turns the generic AI contract into a domain result. It does
 * not touch the database, the lifecycle, or the queue — `ClassificationService`
 * still owns every application effect.
 *
 * A failed call throws. The classification task is retried by the queue, which
 * is the only safe retry: the message is not marked classified until a result
 * has been persisted.
 */

import type {
  ClassificationInput,
  ClassificationProvider,
  ClassificationResult,
  ProviderMeta,
} from '../contracts.js';
import type { DirectAIProvider } from './contracts.js';
import {
  buildClassificationUserPrompt,
  classificationOutputSchema,
  CLASSIFICATION_JSON_SCHEMA,
  CLASSIFICATION_SYSTEM_PROMPT,
} from './classification.schema.js';

export class DirectClassificationProvider implements ClassificationProvider {
  readonly meta: ProviderMeta;

  constructor(private readonly ai: DirectAIProvider) {
    this.meta = {
      name: `${ai.config.provider}:${ai.config.model}`,
      mode: 'production',
      simulated: false,
    };
  }

  async classify(input: ClassificationInput): Promise<ClassificationResult> {
    const result = await this.ai.generateStructured({
      system: CLASSIFICATION_SYSTEM_PROMPT,
      user: buildClassificationUserPrompt(input),
      schemaName: 'MessageClassification',
      jsonSchema: CLASSIFICATION_JSON_SCHEMA,
      validate: (value) => classificationOutputSchema.parse(value),
      temperature: 0.1,
      maxTokens: 500,
    });

    return {
      provider: this.meta.name,
      category: result.data.category,
      confidence: result.data.confidence,
      reasoning: result.data.reasoning,
      ...(result.data.extractedIntent === undefined
        ? {}
        : { extractedIntent: result.data.extractedIntent }),
      requiresHumanReview: result.data.requiresHumanReview,
      simulated: false,
    };
  }
}
