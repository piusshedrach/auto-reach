import { describe, expect, it } from 'vitest';
import { SendRateLimiter } from '../../src/providers/whatsapp/rate-limit.js';

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('SendRateLimiter', () => {
  it('allows sends up to the per-minute budget, then refuses', () => {
    const time = clock();
    const limiter = new SendRateLimiter({
      sendsPerMinute: 2,
      recipientCooldownMs: 0,
      now: time.now,
    });

    expect(limiter.check('2348031234567').allowed).toBe(true);
    expect(limiter.check('2348031234568').allowed).toBe(true);

    const refused = limiter.check('2348031234569');
    expect(refused.allowed).toBe(false);
    expect(refused.reason).toBe('global_rate_limit');
    expect(refused.retryAfterMs).toBeGreaterThan(0);
  });

  it('refills the bucket over time', () => {
    const time = clock();
    const limiter = new SendRateLimiter({
      sendsPerMinute: 1,
      recipientCooldownMs: 0,
      now: time.now,
    });

    expect(limiter.check('2348031234567').allowed).toBe(true);
    expect(limiter.check('2348031234567').allowed).toBe(false);

    time.advance(60_000);
    expect(limiter.check('2348031234567').allowed).toBe(true);
  });

  it('applies the recipient cooldown only after a successful send', () => {
    const time = clock();
    const limiter = new SendRateLimiter({
      sendsPerMinute: 10,
      recipientCooldownMs: 5_000,
      now: time.now,
    });

    // A failed attempt never called recordSuccess, so the retry is allowed.
    expect(limiter.check('2348031234567').allowed).toBe(true);

    limiter.recordSuccess('2348031234567');

    const blocked = limiter.check('2348031234567');
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('recipient_cooldown');
    expect(blocked.retryAfterMs).toBe(5_000);

    time.advance(5_000);
    expect(limiter.check('2348031234567').allowed).toBe(true);
  });

  it('keeps a different recipient independent of one on cooldown', () => {
    const time = clock();
    const limiter = new SendRateLimiter({
      sendsPerMinute: 10,
      recipientCooldownMs: 60_000,
      now: time.now,
    });

    limiter.check('2348031234567');
    limiter.recordSuccess('2348031234567');

    expect(limiter.check('2348031234568').allowed).toBe(true);
  });
});
