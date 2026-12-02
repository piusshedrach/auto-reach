import { describe, expect, it } from 'vitest';
import { parseEnv, ConfigError } from '../../src/config/env.js';
import { DirectClassificationProvider } from '../../src/providers/ai/classification.provider.js';
import { resolveClassificationAIConfig } from '../../src/providers/ai/config.js';
import type {
  AIProviderConfig,
  FetchLike,
  FetchResponseLike,
} from '../../src/providers/ai/contracts.js';
import { AIProviderError, OpenAICompatibleProvider } from '../../src/providers/ai/index.js';

function config(overrides: Partial<AIProviderConfig> = {}): AIProviderConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    baseURL: 'https://api.test/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    timeoutMs: 1_000,
    maxRetries: 0,
    ...overrides,
  };
}

function respond(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): FetchResponseLike {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    text: async () => text,
  };
}

function completion(content: string, usage?: Record<string, number>): unknown {
  return { choices: [{ message: { content } }], usage };
}

function jsonCompletion(payload: unknown): unknown {
  return completion(JSON.stringify(payload));
}

const INPUT = {
  businessId: 'biz_1',
  conversationId: 'conv_1',
  messageId: 'msg_1',
  messageText: 'Yes please send me a sample',
  business: {
    name: 'Acme Dental',
    category: 'dentist',
    location: 'Lagos',
    website: 'https://acme.example',
  },
  history: [{ direction: 'outbound' as const, content: 'We build websites for clinics.' }],
};

describe('OpenAICompatibleProvider + classification', () => {
  it('returns a schema-validated classification and sends the context', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, body: init.body });
      return respond(
        jsonCompletion({
          category: 'interested',
          confidence: 0.91,
          reasoning: 'The recipient asked for the sample.',
          extractedIntent: 'requested the sample',
          requiresHumanReview: false,
        }),
      );
    };

    const provider = new DirectClassificationProvider(
      new OpenAICompatibleProvider({ config: config(), apiKey: 'test', fetchImpl }),
    );

    const result = await provider.classify(INPUT);

    expect(result.category).toBe('interested');
    expect(result.confidence).toBeCloseTo(0.91);
    expect(result.provider).toBe('openai:gpt-test');
    expect(result.simulated).toBe(false);
    expect(result.extractedIntent).toBe('requested the sample');
    expect(result.requiresHumanReview).toBe(false);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.test/v1/chat/completions');

    const body = JSON.parse(calls[0]!.body) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      response_format: { type: string };
    };
    expect(body.model).toBe('gpt-test');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]!.content).toContain('MessageClassification');
    expect(body.messages[1]!.content).toContain('Acme Dental');
    expect(body.messages[1]!.content).toContain('Yes please send me a sample');
    expect(body.messages[1]!.content).toContain('We build websites for clinics.');
  });

  it('retries a 429 and succeeds on the next attempt', async () => {
    let calls = 0;
    const delays: number[] = [];
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      if (calls === 1) {
        return respond({ error: { message: 'slow down' } }, 429, { 'retry-after': '1' });
      }
      return respond(
        jsonCompletion({
          category: 'requesting_information',
          confidence: 0.8,
          reasoning: 'Asked for prices.',
          requiresHumanReview: true,
        }),
      );
    };

    const ai = new OpenAICompatibleProvider({
      config: config({ maxRetries: 2 }),
      apiKey: 'test',
      fetchImpl,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    const result = await ai.generateStructured({
      system: 's',
      user: 'u',
      schemaName: 'X',
      jsonSchema: '{}',
      validate: (v) => v as { category: string },
    });

    expect(result.attempts).toBe(2);
    expect(delays).toEqual([1_000]);
    expect(calls).toBe(2);
  });

  it('drops response_format once when the endpoint rejects it, then remembers', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      bodies.push(body);
      if (body.response_format !== undefined) {
        return respond(
          { error: { message: 'response_format is not supported for this model' } },
          400,
        );
      }
      return respond(
        jsonCompletion({
          category: 'requesting_information',
          confidence: 0.77,
          reasoning: 'Asked for the price list.',
          requiresHumanReview: true,
        }),
      );
    };

    const provider = new DirectClassificationProvider(
      new OpenAICompatibleProvider({ config: config(), apiKey: 'test', fetchImpl }),
    );

    const result = await provider.classify(INPUT);
    expect(result.category).toBe('requesting_information');

    // One rejected attempt, one accepted attempt — not a quota retry.
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.response_format).toEqual({ type: 'json_object' });
    expect(bodies[1]!.response_format).toBeUndefined();

    // The capability is cached: the next call skips JSON mode entirely.
    await provider.classify(INPUT);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]!.response_format).toBeUndefined();
  });

  it('still fails when JSON mode is rejected for an unrelated 400', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return respond({ error: { message: 'max_tokens is too large' } }, 400);
    };

    const provider = new OpenAICompatibleProvider({
      config: config(),
      apiKey: 'test',
      fetchImpl,
    });

    await expect(
      provider.generateStructured({
        system: 's',
        user: 'u',
        schemaName: 'X',
        jsonSchema: '{}',
        validate: (v) => v,
      }),
    ).rejects.toMatchObject({ code: 'http_error', retryable: false });
    expect(calls).toBe(1);
  });

  it('does not retry an auth failure', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return respond({ error: { message: 'bad key' } }, 401);
    };

    const provider = new OpenAICompatibleProvider({
      config: config({ maxRetries: 3 }),
      apiKey: 'wrong',
      fetchImpl,
      sleep: async () => undefined,
    });

    await expect(
      provider.generateStructured({
        system: 's',
        user: 'u',
        schemaName: 'X',
        jsonSchema: '{}',
        validate: (v) => v,
      }),
    ).rejects.toMatchObject({ code: 'auth', retryable: false });
    expect(calls).toBe(1);
  });

  it('rejects unparseable content without retrying', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return respond(completion('Here is the answer: interested!'));
    };

    const provider = new OpenAICompatibleProvider({
      config: config({ maxRetries: 2 }),
      apiKey: 'test',
      fetchImpl,
      sleep: async () => undefined,
    });

    await expect(
      provider.generateStructured({
        system: 's',
        user: 'u',
        schemaName: 'X',
        jsonSchema: '{}',
        validate: (v) => v,
      }),
    ).rejects.toMatchObject({ code: 'invalid_json', retryable: false });
    expect(calls).toBe(1);
  });

  it('rejects a category outside the documented set', async () => {
    const fetchImpl: FetchLike = async () =>
      respond(
        jsonCompletion({
          category: 'maybe_interested',
          confidence: 0.5,
          reasoning: 'unclear',
          requiresHumanReview: true,
        }),
      );

    const provider = new DirectClassificationProvider(
      new OpenAICompatibleProvider({ config: config(), apiKey: 'test', fetchImpl }),
    );

    await expect(provider.classify(INPUT)).rejects.toMatchObject({
      code: 'schema_invalid',
      retryable: false,
    });
  });

  it('times out and retries, then surfaces a timeout error', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    };

    const provider = new OpenAICompatibleProvider({
      config: config({ timeoutMs: 10, maxRetries: 1 }),
      apiKey: 'test',
      fetchImpl,
      sleep: async () => undefined,
    });

    await expect(
      provider.generateStructured({
        system: 's',
        user: 'u',
        schemaName: 'X',
        jsonSchema: '{}',
        validate: (v) => v,
      }),
    ).rejects.toBeInstanceOf(AIProviderError);
    expect(calls).toBe(2);
  });

  it('preserves a low-confidence ambiguous result for the lifecycle to route', async () => {
    const fetchImpl: FetchLike = async () =>
      respond(
        jsonCompletion({
          category: 'ambiguous',
          confidence: 0.2,
          reasoning: 'The reply is too vague.',
          requiresHumanReview: true,
        }),
      );

    const provider = new DirectClassificationProvider(
      new OpenAICompatibleProvider({ config: config(), apiKey: 'test', fetchImpl }),
    );

    const result = await provider.classify({ ...INPUT, messageText: 'Okay' });

    expect(result.category).toBe('ambiguous');
    expect(result.confidence).toBeCloseTo(0.2);
    expect(result.requiresHumanReview).toBe(true);
  });
});

describe('classification AI config', () => {
  it('selects OpenRouter from its key and default URL', () => {
    const env = parseEnv({ NODE_ENV: 'test', OPENROUTER_API_KEY: 'or-key' });
    const { config: ai, apiKey } = resolveClassificationAIConfig(env);

    expect(ai.provider).toBe('openrouter');
    expect(ai.baseURL).toBe('https://openrouter.ai/api/v1');
    expect(ai.apiKeyEnv).toBe('OPENROUTER_API_KEY');
    expect(apiKey).toBe('or-key');
  });

  it('selects OpenAI from its key and default URL', () => {
    const env = parseEnv({ NODE_ENV: 'test', OPENAI_API_KEY: 'oa-key' });
    const { config: ai } = resolveClassificationAIConfig(env);

    expect(ai.provider).toBe('openai');
    expect(ai.baseURL).toBe('https://api.openai.com/v1');
    expect(ai.model).toBe('gpt-4o-mini');
  });

  it('honours explicit provider, base URL, and model', () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      OPENAI_API_KEY: 'oa-key',
      CLASSIFICATION_PROVIDER: 'openai',
      CLASSIFICATION_BASE_URL: 'https://gateway.example/v1/',
      CLASSIFICATION_MODEL: 'custom-model',
    });
    const { config: ai } = resolveClassificationAIConfig(env);

    expect(ai.baseURL).toBe('https://gateway.example/v1');
    expect(ai.model).toBe('custom-model');
  });

  it('fails loudly when the key is missing', () => {
    const env = parseEnv({ NODE_ENV: 'test' });
    expect(() => resolveClassificationAIConfig(env)).toThrow(ConfigError);
  });
});
