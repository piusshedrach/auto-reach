/**
 * Live check for the real classification provider.
 *
 * Everything else about the classifier is covered by fixture tests, which never
 * touch the network. This script answers the one question tests cannot: does the
 * configured key + model actually return a schema-valid classification?
 *
 *   npm run ai:check
 *
 * It prints the provider, model, category, confidence and latency. The API key
 * is never printed. Exit code 1 means the classifier is not usable.
 */

import { ConfigError, env } from '../src/config/env.js';
import { createClassificationProvider } from '../src/providers/ai/index.js';
import { AIProviderError } from '../src/providers/ai/contracts.js';

const SAMPLE = {
  businessId: 'ai_check',
  conversationId: 'ai_check',
  messageId: 'ai_check',
  messageText: 'How much for a website? Send me the price list.',
  business: {
    name: 'Acme Dental',
    category: 'dentist',
    location: 'Lagos',
    website: null,
  },
  history: [
    { direction: 'outbound' as const, content: 'We build websites for clinics. Interested?' },
  ],
};

async function main(): Promise<number> {
  let provider;
  try {
    provider = createClassificationProvider(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\nClassification AI is not configured.\n\n${error.message}\n`);
      return 1;
    }
    throw error;
  }

  console.log(`provider : ${provider.meta.name}`);
  console.log('sample   : "How much for a website? Send me the price list."');
  console.log('calling…');

  const startedAt = Date.now();
  try {
    const result = await provider.classify(SAMPLE);
    const latencyMs = Date.now() - startedAt;

    console.log(`\nOK in ${latencyMs}ms`);
    console.log(`  category            : ${result.category}`);
    console.log(`  confidence          : ${result.confidence}`);
    console.log(`  requiresHumanReview : ${result.requiresHumanReview ?? false}`);
    if (result.extractedIntent) console.log(`  extractedIntent     : ${result.extractedIntent}`);
    console.log(`  reasoning           : ${result.reasoning}`);

    // The sample asks for prices, so a working model should not call it interest
    // or an opt-out. This is a smoke signal, not a grading rule.
    if (result.category === 'requesting_information') {
      console.log('\nExpected category. The live classifier works.');
    } else {
      console.log(
        `\nReturned "${result.category}" instead of "requesting_information". ` +
          'Usable, but worth a look at the prompt.',
      );
    }
    return 0;
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (error instanceof AIProviderError) {
      console.error(`\nFAILED in ${latencyMs}ms`);
      console.error(`  code      : ${error.code}`);
      console.error(`  retryable : ${error.retryable}`);
      console.error(`  message   : ${error.message}`);
    } else {
      console.error(`\nFAILED in ${latencyMs}ms`);
      console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}

const code = await main();
process.exit(code);
