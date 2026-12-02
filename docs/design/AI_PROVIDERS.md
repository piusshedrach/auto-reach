# Direct AI providers

**Source of truth:** `src/providers/ai/` — contracts, the OpenAI-compatible
adapter, the classification adapter, and configuration resolution.

This document covers the boundary between the application and a model API. It
does not describe the classification *rules*: those live in the lifecycle table
(`src/domain/lifecycle.ts`) and in `ClassificationService`.

---

## Why one adapter

OpenAI and OpenRouter both expose `POST {baseURL}/chat/completions` with the same
body. Keeping one adapter means:

- no `if (provider === 'openrouter')` anywhere in a workflow service;
- switching providers is an env change, not a code change;
- the test suite exercises one code path, not two.

A gateway with a different shape would need its own adapter implementing
`DirectAIProvider`; nothing else changes.

---

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CLASSIFICATION_PROVIDER` | inferred from the key (`openrouter` or `openai`) | Logical provider name. |
| `CLASSIFICATION_MODEL` | `openai/gpt-4o-mini` (OpenRouter), `gpt-4o-mini` (OpenAI) | Model id sent to the API. |
| `CLASSIFICATION_BASE_URL` | `https://openrouter.ai/api/v1` or `https://api.openai.com/v1` | Endpoint base, no trailing slash needed. |
| `CLASSIFICATION_TIMEOUT_MS` | `60000` | Per-call ceiling. Exceeding it is a retryable timeout. |
| `CLASSIFICATION_MAX_RETRIES` | `2` | Additional attempts after the first call. |
| `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | — | Read here and handed to the adapter. Never logged or stored. |

An unknown `CLASSIFICATION_PROVIDER` is accepted only with an explicit
`CLASSIFICATION_BASE_URL` and `CLASSIFICATION_MODEL`; otherwise boot fails with a
`ConfigError`. A missing key also fails at boot, not on the first reply.

Empty values are treated as unset (`D-49`), so a placeholder left in `.env`
cannot masquerade as a credential.

---

## Request and response

`DirectAIProvider.generateStructured<T>(request)` takes:

```ts
{
  system: string;
  user: string;
  schemaName: string;
  jsonSchema: string;              // embedded in the system prompt
  validate: (value: unknown) => T; // Zod in practice
  temperature?: number;
  maxTokens?: number;
}
```

and returns `{ data, provider, model, usage, raw, attempts }`.

The adapter sends `response_format: { type: 'json_object' }`. Strict
`json_schema` mode is deliberately not used: many models behind OpenRouter do not
support it. Because the validator runs on our side, the safety property does not
depend on the provider honouring the schema (`D-46`).

Some models wrap JSON in markdown fences; those are stripped. Message content
may be a string or an array of parts; both are handled.

Not every endpoint accepts `response_format` — the free OpenRouter Nemotron
model, for example, advertises only `temperature` and `max_tokens`. A 400/422
whose body names the parameter is treated as a capability gap: the same request
is sent once more without it, and every later call skips JSON mode (`D-51`).
Any other 400 stays a failure. Correctness is unaffected either way because the
prompt still demands a JSON object and Zod still validates it.

---

## Failure policy

| Failure | Code | Retried? |
|---|---|---|
| Timeout | `timeout` | yes |
| 429 | `rate_limited` | yes, honouring `Retry-After` |
| 5xx | `http_error` | yes |
| 401 / 403 | `auth` | no |
| Other 4xx | `http_error` | no |
| Content is not JSON | `invalid_json` | no |
| JSON is not the expected shape | `schema_invalid` | no |
| DNS / socket error | `network` | yes |

Schema-invalid content is not retried because the prompt did not change; a second
identical call only burns quota (`D-47`).

Every error is an `AIProviderError` with `retryable` and `statusCode`. A thrown
error leaves the message unclassified, so the queue retries the task — the only
safe retry (`D-48`).

---

## Classification contract

The model returns:

```ts
{
  category:
    | 'interested' | 'not_interested' | 'automated_reply'
    | 'requesting_information' | 'requesting_call' | 'follow_up_later'
    | 'opt_out' | 'ambiguous' | 'other';
  confidence: number;       // 0..1
  reasoning: string;
  extractedIntent?: string;
  requiresHumanReview: boolean;
}
```

All fields are validated. A category outside the set is `schema_invalid`.

The prompt sets the distinctions the spec calls out: automated acknowledgements
vs. humans, interest vs. information requests, rejection, later follow-up,
explicit opt-outs, and ambiguity. A short "Okay" is explicitly **not** interest.

`requiresHumanReview` is advisory. The lifecycle guards decide the business
status (`D-50`); in particular, an `interested` result below
`MIN_INTERESTED_CONFIDENCE` (0.6) is parked for review, and `opt_out` always wins.

---

## What the service still owns

`ClassificationService` persists the result, advances the business through the
lifecycle, records the event, applies opt-out suppression, and enqueues the next
stage. The provider cannot:

- write to the database;
- change a business status;
- enqueue work;
- call another provider.

---

## Verification

- `tests/providers/ai-classifier.test.ts` pins success, 429 retry, auth
  no-retry, unparseable content, unknown category, timeout, low confidence, and
  config resolution. No network call is made; HTTP is injected.
- `tests/services/workflow.classification.test.ts` proves the deterministic
  outcomes are unchanged with the simulated provider.

A live model call needs a real key and is not part of the test suite. When one is
configured, `APP_MODE=production` still refuses to boot until the agent runner
and deployment adapters exist (`D-36`).
