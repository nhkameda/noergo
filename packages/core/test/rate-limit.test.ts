import { beforeEach, describe, expect, it } from 'vitest';
import { rateLimit, rateLimitAnonymous, resetRateLimits, type RateLimit } from '../src/rate-limit';

const MINUTE: RateLimit = { limit: 2, windowSeconds: 60 };
/** More keys than one table holds (50,000). */
const FLOOD = 60_000;

/** How many of FLOOD new keys were refused. */
function flood(take: (id: string, limit: RateLimit) => { ok: boolean }, prefix: string): number {
  let refused = 0;
  for (let i = 0; i < FLOOD; i++) if (!take(`${prefix}:${i}`, MINUTE).ok) refused++;
  return refused;
}

describe('rate limits under a flood of keys', () => {
  beforeEach(() => resetRateLimits());

  it('a full table refuses no new key', () => {
    expect(flood(rateLimitAnonymous, 'shared:snapshot')).toBe(0);
    expect(flood(rateLimit, 'ops')).toBe(0);
  });

  it('anonymous keys never crowd out a signed-in person, nor reset their count', () => {
    rateLimit('ops:spent', MINUTE);
    rateLimit('ops:spent', MINUTE);
    flood(rateLimitAnonymous, 'shared:snapshot');
    expect(rateLimit('ops:someone', MINUTE).ok).toBe(true);
    expect(rateLimit('ops:spent', MINUTE).ok).toBe(false);
  });

  it('evicts the windows nearest their end: a flood of minute keys does not reset an hour', () => {
    const HOUR: RateLimit = { limit: 1, windowSeconds: 3600 };
    expect(rateLimitAnonymous('dcr:one', HOUR).ok).toBe(true);
    flood(rateLimitAnonymous, 'oauth');
    expect(rateLimitAnonymous('dcr:one', HOUR).ok).toBe(false);
  });
});
