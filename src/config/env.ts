/**
 * Configuration is loaded once, validated once, and then treated as immutable.
 *
 * Rules:
 *   - Nothing else in the codebase reads `process.env` directly.
 *   - Secrets never leave this module except into the adapter that needs them.
 *   - Production never silently falls back to simulation (plan §2.2 / §16).
 */

import 'dotenv/config';
import { z } from 'zod';

const OptionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_MODE: z.enum(['simulation', 'production']).default('simulation'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  /** SQLite file path, or `:memory:` in tests. */
  DATABASE_URL: z.string().min(1).default('./data/database.sqlite'),
  /** Root for per-business workspaces. Never derived from business names. */
  DATA_DIR: z.string().min(1).default('./data'),

  REDIS_HOST: z.string().min(1).default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
  REDIS_PASSWORD: OptionalSecret,

  /**
   * Queue transport. `sqlite` uses the `tasks` table (no daemon, transactional
   * with business state). `bullmq` requires a reachable Redis.
   */
  QUEUE_DRIVER: z.enum(['sqlite', 'bullmq']).default('sqlite'),

  // --- AI providers (unused in Phase 1, validated when their phase lands) ---
  OPENROUTER_API_KEY: OptionalSecret,
  OPENAI_API_KEY: OptionalSecret,
  CLASSIFICATION_PROVIDER: OptionalSecret,
  CLASSIFICATION_MODEL: OptionalSecret,
  CLASSIFICATION_BASE_URL: OptionalSecret,
  /** Per-call ceiling. Exceeding it yields a retryable timeout. */
  CLASSIFICATION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
  /** Additional attempts after the first call (0 = no retry). */
  CLASSIFICATION_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  RESEARCH_PROVIDER: OptionalSecret,
  RESEARCH_MODEL: OptionalSecret,
  RESEARCH_EXECUTABLE: OptionalSecret,
  PREDESIGN_PROVIDER: OptionalSecret,
  PREDESIGN_MODEL: OptionalSecret,
  DEVELOPMENT_PROVIDER: OptionalSecret,
  DEVELOPMENT_MODEL: OptionalSecret,
  DEVELOPMENT_EXECUTABLE: OptionalSecret,

  // --- Agent execution (Phase 6) ---
  AGENT_CALLBACK_BASE_URL: OptionalSecret,
  AGENT_TOKEN_SECRET: OptionalSecret,
  /**
   * Which CLI provider runs the research/design/development stages.
   * Unset means no agent provider is configured, and production cannot boot.
   *
   * `freebuff` requires a headless prompt interface (the installed 0.2.38 has
   * none). `freebuff-gui` drives the interactive TUI through the Munim desktop
   * automation MCP server; it needs a logged-in desktop session.
   */
  AGENT_PROVIDER: z.enum(['freebuff', 'freebuff-gui']).optional(),
  /** Executable name on `PATH`, or an absolute path. */
  FREEBUFF_EXECUTABLE: OptionalSecret,
  /** Munim MCP server executable, used only by `freebuff-gui`. */
  MUNIM_EXECUTABLE: OptionalSecret,
  /** Freebuff's per-project chat store; the GUI runner watches it to know when a turn ends. */
  FREEBUFF_SESSION_ROOT: OptionalSecret,
  /** Ceiling for one agent execution, including the CLI itself. */
  AGENT_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
  /** How long the GUI may take to open, focus, and accept the prompt. */
  AGENT_STARTUP_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(90_000),
  /** Splash/fingerprint/ad settling time before the first keystroke. */
  AGENT_GUI_SETTLE_MS: z.coerce.number().int().min(0).max(600_000).default(30_000),
  /** One submission attempt; the prompt is retyped if it has not landed by then. */
  AGENT_GUI_RETRY_MS: z.coerce.number().int().min(1_000).max(300_000).default(20_000),

  // --- Deployment (Phase 9) ---
  /**
   * `vercel` is the only adapter. Unset means no deployment provider, and a
   * production run refuses to boot rather than falling back to simulation.
   */
  DEPLOYMENT_PROVIDER: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(['vercel']).optional(),
  ),
  VERCEL_TOKEN: OptionalSecret,
  /** Team or user scope for the API call. Optional for personal accounts. */
  VERCEL_TEAM_ID: OptionalSecret,
  /**
   * `preview` creates an unaliased deployment per generation, so re-running a
   * business never overwrites a site a prospect is already looking at.
   */
  VERCEL_TARGET: z.enum(['preview', 'production']).default('preview'),
  /** Ceiling for the whole build, including polling. */
  DEPLOYMENT_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
  DEPLOYMENT_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(3_000),
  /** Ceiling for a single Vercel HTTP call. */
  DEPLOYMENT_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),

  /**
   * Overrides the message that announces a deployed website (plan §14.1).
   * Multiline values are allowed. Both placeholders are mandatory: a preview
   * message without the link, or without the business name, is a bug.
   */
  PREVIEW_MESSAGE_TEMPLATE: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .min(1)
      .max(2_000)
      .superRefine((body, ctx) => {
        for (const variable of ['businessName', 'url']) {
          if (!body.includes(`{{${variable}}}`)) {
            ctx.addIssue({
              code: 'custom',
              message: `must contain {{${variable}}}`,
            });
          }
        }
      })
      .optional(),
  ),

  // --- WhatsApp (Phase 4) ---
  /**
   * `simulation` keeps the pipeline on the simulated provider. `baileys` links a
   * real number as a device and sends real messages. There is deliberately no
   * `auto`: a real number must be chosen, never inferred from credentials.
   */
  WHATSAPP_PROVIDER: z.enum(['simulation', 'baileys']).default('simulation'),
  /** Linked-device credentials. Under `DATA_DIR`, which is gitignored. */
  WHATSAPP_AUTH_DIR: z.string().min(1).default('./data/whatsapp-auth'),
  /** Root holding one auth directory per linked account (multi-account). */
  WHATSAPP_ACCOUNTS_DIR: z.string().min(1).default('./data/whatsapp-accounts'),
  /**
   * E.164 digits (country code first) used to request a pairing code instead of
   * printing a QR payload. Should be the dedicated outreach number.
   */
  WHATSAPP_PAIRING_NUMBER: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .regex(/^[1-9]\d{7,14}$/, 'must be digits only, with country code and no plus sign')
      .optional(),
  ),
  WHATSAPP_DEVICE_NAME: z.string().min(1).default('Auto-Reach'),
  /** Global send budget for this number. Conservative on purpose. */
  WHATSAPP_SENDS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(10),
  /** Minimum gap after a *successful* send to the same number. */
  WHATSAPP_RECIPIENT_COOLDOWN_MS: z.coerce.number().int().min(0).default(60_000),
  /** Local send timeout. Exceeding it yields `uncertain`, never a silent retry. */
  WHATSAPP_SEND_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
});

export type Env = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(issues: readonly string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Parse and validate configuration. Pure — pass `process.env` or a fixture.
 * Throws `ConfigError` with every problem at once rather than the first.
 */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }

  const env = result.data;

  // The plan forbids a silent production → simulation fallback. Fail loudly.
  if (env.NODE_ENV === 'production' && env.APP_MODE === 'simulation') {
    throw new ConfigError([
      'APP_MODE: production builds must not run in simulation mode. ' +
        'Set APP_MODE=production or NODE_ENV=development.',
    ]);
  }

  return Object.freeze(env);
}

/** Process-wide configuration. Imported by composition roots only. */
export const env: Env = parseEnv();
