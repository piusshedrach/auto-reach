/**
 * Direct AI provider contracts (plan §9.1).
 *
 * These types are the boundary between "call a model over HTTP" and "classify a
 * reply". OpenRouter and OpenAI are both reached through the same
 * OpenAI-compatible shape, so no vendor name appears in a workflow service.
 *
 * The provider validates nothing about the *meaning* of a result: it returns the
 * parsed, schema-validated object and the classification adapter maps it onto
 * the domain. A model can never invoke an application operation from here.
 */

export interface AIProviderConfig {
  /** Logical provider, e.g. `openrouter` or `openai`. Used in logs and metadata. */
  provider: string;
  model: string;
  /** Base URL without a trailing slash, e.g. `https://api.openai.com/v1`. */
  baseURL: string;
  /** Name of the environment variable that holds the key. Never the key itself. */
  apiKeyEnv: string;
  timeoutMs: number;
  /** Additional attempts after the first call. `0` means a single attempt. */
  maxRetries: number;
}

export interface AIUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * A request for one structured JSON object.
 *
 * `jsonSchema` is embedded in the system prompt rather than sent as a strict
 * `response_format` schema: OpenRouter proxies many models, and not all of them
 * accept the strict JSON-schema mode. Validation is ours (`validate`) and is
 * authoritative either way.
 */
export interface StructuredAIRequest<T> {
  system: string;
  user: string;
  /** Short name of the expected object, used in the prompt and in errors. */
  schemaName: string;
  /** JSON Schema shown to the model. */
  jsonSchema: string;
  /** Throws when `value` does not match the expected shape. */
  validate: (value: unknown) => T;
  temperature?: number;
  maxTokens?: number;
}

export interface StructuredAIResult<T> {
  data: T;
  provider: string;
  model: string;
  usage: AIUsage | null;
  /** Raw response content, retained for logs and debugging. */
  raw: string;
  /** Total calls made, including retries. */
  attempts: number;
}

/** The vendor-independent contract the classification service depends on. */
export interface DirectAIProvider {
  readonly config: AIProviderConfig;
  generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>>;
}

export type AIErrorCode =
  | 'timeout'
  | 'rate_limited'
  | 'auth'
  | 'http_error'
  | 'invalid_json'
  | 'schema_invalid'
  | 'network';

export class AIProviderError extends Error {
  constructor(
    readonly code: AIErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly statusCode: number | null = null,
    /** Delay requested by the provider, when it sent one. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}

/** Minimal HTTP surface, injected in tests so no network call is made. */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  /** Lower-cased header names. Only `retry-after` is read. */
  headers?: Record<string, string | undefined>;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<FetchResponseLike>;
