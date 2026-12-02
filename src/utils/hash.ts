import { createHash, timingSafeEqual } from 'node:crypto';

/** Lower-case hex SHA-256. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Deterministic opaque id. Used where a retry must address the same row without
 * storing a mapping first — e.g. the message row for an outreach task.
 */
export function deterministicId(prefix: string, seed: string, length = 24): string {
  return `${prefix}_${sha256Hex(seed).slice(0, length)}`;
}

/** Constant-time comparison for callback tokens. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
