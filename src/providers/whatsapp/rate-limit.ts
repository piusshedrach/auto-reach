/**
 * Outbound pacing.
 *
 * A 500-row CSV must not become 500 messages in five seconds. That burst is the
 * behaviour WhatsApp treats as spam, and the penalty is the number itself. Two
 * limits therefore run before every real send:
 *
 *   - a global token bucket (messages per minute for this number), and
 *   - a per-recipient cooldown measured from the last *successful* send, so a
 *     failed attempt can be retried immediately instead of waiting out a
 *     cooldown it never earned.
 *
 * Deliberately in-memory: the limit protects one running process, which is what
 * this deployment is. A second worker process would need shared state, and that
 * is a distributed-rate-limiter decision, not something to improvise here.
 */

export type RateLimitReason = 'global_rate_limit' | 'recipient_cooldown';

export interface RateLimitDecision {
  allowed: boolean;
  reason?: RateLimitReason;
  /** How long the caller should wait before asking again. */
  retryAfterMs: number;
}

export interface SendRateLimiterOptions {
  /** Bucket capacity and refill rate, per minute. Minimum 1. */
  sendsPerMinute: number;
  /** 0 disables the per-recipient cooldown. */
  recipientCooldownMs: number;
  /** Milliseconds. Injected for deterministic tests. */
  now?: () => number;
}

export class SendRateLimiter {
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly now: () => number;
  private readonly lastSuccess = new Map<string, number>();

  private tokens: number;
  private lastRefillAt: number;

  constructor(private readonly options: SendRateLimiterOptions) {
    this.now = options.now ?? Date.now;
    this.capacity = Math.max(1, Math.floor(options.sendsPerMinute));
    this.refillPerMs = this.capacity / 60_000;
    this.tokens = this.capacity;
    this.lastRefillAt = this.now();
  }

  /**
   * Consume one token if the send is allowed.
   *
   * Consumption happens on `allowed`, not on success: erring towards fewer sends
   * is the safe direction, and the refusal is reported rather than silently
   * dropped.
   */
  check(recipient: string): RateLimitDecision {
    const now = this.now();
    this.refill(now);

    const cooldownMs = this.options.recipientCooldownMs;
    const lastAt = this.lastSuccess.get(recipient);
    if (cooldownMs > 0 && lastAt !== undefined) {
      const elapsed = now - lastAt;
      if (elapsed < cooldownMs) {
        return {
          allowed: false,
          reason: 'recipient_cooldown',
          retryAfterMs: cooldownMs - elapsed,
        };
      }
    }

    if (this.tokens < 1) {
      return {
        allowed: false,
        reason: 'global_rate_limit',
        retryAfterMs: Math.ceil((1 - this.tokens) / this.refillPerMs),
      };
    }

    this.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Only a confirmed send starts the recipient's cooldown. */
  recordSuccess(recipient: string): void {
    this.lastSuccess.set(recipient, this.now());
  }

  private refill(now: number): void {
    const elapsed = Math.max(0, now - this.lastRefillAt);
    if (elapsed === 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    this.lastRefillAt = now;
  }
}
