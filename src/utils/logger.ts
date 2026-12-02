import { pino, type Logger } from 'pino';
import { env } from '../config/env.js';

/** Paths whose values must never reach a log sink. */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.apiKey',
  '*.api_key',
  '*.token',
  '*.password',
  '*.secret',
  'env.OPENROUTER_API_KEY',
  'env.OPENAI_API_KEY',
  'env.VERCEL_TOKEN',
  'env.AGENT_TOKEN_SECRET',
  'env.REDIS_PASSWORD',
];

const base = pino({
  level: env.LOG_LEVEL,
  redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  base: { app: 'auto-reach', mode: env.APP_MODE },
  timestamp: pino.stdTimeFunctions.isoTime,
});

/** Structured logger. One child per component, never `console.log`. */
export function createLogger(component: string): Logger {
  return base.child({ component });
}

export type { Logger };
