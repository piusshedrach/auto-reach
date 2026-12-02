/**
 * OpenAI-compatible direct model provider (plan §9.1–§9.2).
 *
 * One adapter serves both OpenAI and OpenRouter because both expose
 * `POST {baseURL}/chat/completions`. Vendor choice is configuration, not code.
 *
 * Behaviour that matters for a cold-outreach pipeline:
 *   - A timeout is a *retryable* failure, never a guessed category.
 *   - A malformed or schema-invalid response is *not* retried: the prompt did
 *     not change, so an immediate second call only burns quota.
 *   - 429 and 5xx are retried with exponential backoff, honouring Retry-After.
 *   - Every failure is an `AIProviderError` with a stable code so the queue can
 *     decide whether to retry the task.
 */

import type {
  AIProviderConfig,
  AIProviderError,
  AIUsage,
  DirectAIProvider,
  FetchLike,
  FetchResponseLike,
  StructuredAIRequest,
  StructuredAIResult,
} from './contracts.js';
import { AIProviderError as ProviderError } from './contracts.js';

export interface AILogger {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
}

export interface OpenAICompatibleOptions {
  config: AIProviderConfig;
  apiKey: string;
  fetchImpl?: FetchLike;
  /** Injected in tests to avoid real backoff delays. */
  sleep?: (ms: number) => Promise<void>;
  logger?: AILogger;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string; code?: string | number };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class OpenAICompatibleProvider implements DirectAIProvider {
  readonly config: AIProviderConfig;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger?: AILogger;
  /**
   * Cleared for good the first time a provider rejects `response_format`.
   * The prompt already demands JSON and Zod is the real gate, so losing JSON
   * mode costs robustness, not correctness.
   */
  private jsonMode = true;

  constructor(options: OpenAICompatibleOptions) {
    this.config = options.config;
    this.apiKey = options.apiKey;
    this.fetchImpl =
      options.fetchImpl ??
      ((url, init) => fetch(url, init) as unknown as ReturnType<FetchLike>);
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger;
  }

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    const attemptsAllowed = this.config.maxRetries + 1;
    let lastError: ProviderError | null = null;

    for (let attempt = 1; attempt <= attemptsAllowed; attempt += 1) {
      try {
        const parsed = await this.callOnce(request);
        return {
          data: parsed.data,
          provider: this.config.provider,
          model: this.config.model,
          usage: parsed.usage,
          raw: parsed.raw,
          attempts: attempt,
        };
      } catch (error) {
        const providerError =
          error instanceof ProviderError
            ? error
            : new ProviderError('network', messageOf(error), true);

        lastError = providerError;

        if (!providerError.retryable || attempt >= attemptsAllowed) {
          throw providerError;
        }

        const delayMs = providerError.retryAfterMs ?? this.backoffMs(attempt);
        this.logger?.warn(
          {
            provider: this.config.provider,
            model: this.config.model,
            attempt,
            code: providerError.code,
            statusCode: providerError.statusCode,
            delayMs,
          },
          'AI call failed; retrying',
        );
        await this.sleep(delayMs);
      }
    }

    // Unreachable: the loop either returns or throws. Kept for the type checker.
    throw lastError ?? new ProviderError('network', 'AI call failed', false);
  }

  private async callOnce<T>(
    request: StructuredAIRequest<T>,
  ): Promise<{ data: T; raw: string; usage: AIUsage | null }> {
    let { response, text } = await this.post(this.bodyFor(request, this.jsonMode));

    if (!response.ok && this.jsonMode && isUnsupportedJsonMode(response.status, text)) {
      this.logger?.warn(
        {
          provider: this.config.provider,
          model: this.config.model,
          statusCode: response.status,
        },
        'AI provider rejected response_format; continuing without JSON mode',
      );
      this.jsonMode = false;
      ({ response, text } = await this.post(this.bodyFor(request, false)));
    }

    if (!response.ok) {
      throw this.httpError(response.status, text, response.headers);
    }

    let payload: ChatCompletionResponse;
    try {
      payload = JSON.parse(text) as ChatCompletionResponse;
    } catch (error) {
      throw new ProviderError(
        'invalid_json',
        `AI response was not JSON: ${messageOf(error)}`,
        false,
        response.status,
      );
    }

    const raw = extractContent(payload);
    if (raw === null) {
      throw new ProviderError(
        'invalid_json',
        'AI response had no message content',
        false,
        response.status,
      );
    }

    const parsedJson = parseJsonObject(raw);
    let data: T;
    try {
      data = request.validate(parsedJson);
    } catch (error) {
      throw new ProviderError(
        'schema_invalid',
        `AI response did not match ${request.schemaName}: ${messageOf(error)}`,
        false,
        response.status,
      );
    }
    return { data, raw, usage: mapUsage(payload.usage) };
  }

  private bodyFor<T>(request: StructuredAIRequest<T>, jsonMode: boolean): Record<string, unknown> {
    return {
      model: this.config.model,
      messages: [
        {
          role: 'system',
          content: `${request.system}\n\nReturn only one JSON object named "${request.schemaName}" that matches this JSON Schema:\n${request.jsonSchema}`,
        },
        { role: 'user', content: request.user },
      ],
      // `json_object` is supported far more widely by OpenRouter models than
      // strict `json_schema`. Our Zod validator is the real gate.
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      temperature: request.temperature ?? 0.1,
      ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    };
  }

  private async post(
    body: Record<string, unknown>,
  ): Promise<{ response: FetchResponseLike; text: string }> {
    const url = `${this.config.baseURL.replace(/\/+$/, '')}/chat/completions`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);

    let response: FetchResponseLike;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'X-Title': 'Auto-Reach',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        throw new ProviderError('timeout', `AI call exceeded ${this.config.timeoutMs}ms`, true);
      }
      throw new ProviderError('network', messageOf(error), true);
    } finally {
      clearTimeout(timer);
    }

    return { response, text: await response.text() };
  }

  private httpError(
    status: number,
    text: string,
    headers: Record<string, string | undefined> | undefined,
  ): ProviderError {
    const detail = providerMessage(text);
    if (status === 401 || status === 403) {
      return new ProviderError('auth', `AI provider rejected the key (${status}): ${detail}`, false, status);
    }
    if (status === 429) {
      return new ProviderError(
        'rate_limited',
        `AI provider rate limited the request: ${detail}`,
        true,
        status,
        retryAfterMs(headers),
      );
    }
    const retryable = status >= 500;
    return new ProviderError(
      'http_error',
      `AI provider returned ${status}: ${detail}`,
      retryable,
      status,
      retryable ? retryAfterMs(headers) : null,
    );
  }

  private backoffMs(attempt: number): number {
    return 500 * 2 ** (attempt - 1);
  }
}

/**
 * Some endpoints (several free OpenRouter models among them) do not accept
 * `response_format`. They answer 400/422 naming the parameter. That is a
 * capability gap, not a bad request we should keep repeating.
 */
function isUnsupportedJsonMode(status: number, text: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /response_format|json_object|json mode|structured output/i.test(text);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function providerMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as ChatCompletionResponse;
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return text.slice(0, 300);
}

function extractContent(payload: ChatCompletionResponse): string | null {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (typeof part === 'object' && part !== null && 'text' in part) {
          const value = (part as { text?: unknown }).text;
          return typeof value === 'string' ? value : '';
        }
        return '';
      })
      .join('');
    return parts.length > 0 ? parts : null;
  }
  return null;
}

/** Strip markdown fences some models add around JSON. */
function parseJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch (error) {
    throw new ProviderError(
      'invalid_json',
      `AI message content was not valid JSON: ${messageOf(error)}`,
      false,
    );
  }
}

function mapUsage(usage: ChatCompletionResponse['usage']): AIUsage | null {
  if (!usage) return null;
  const prompt = usage.prompt_tokens ?? 0;
  const completion = usage.completion_tokens ?? 0;
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: usage.total_tokens ?? prompt + completion,
  };
}

function retryAfterMs(headers: Record<string, string | undefined> | undefined): number | null {
  const raw = headers?.['retry-after'];
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}
