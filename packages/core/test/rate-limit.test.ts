import { beforeEach, describe, expect, it } from 'vitest';
import { networkKey, rateLimit, rateLimitAnonymous, resetRateLimits, type RateLimit } from '../src/rate-limit';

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

describe('networkKey', () => {
  it('counts an IPv6 address by its /64, however it is written', () => {
    const net = networkKey('2001:db8:a:b::1');
    expect(net).toBe('2001:db8:a:b::/64');
    for (const same of ['2001:0db8:000a:000b:ffff:ffff:ffff:ffff', '2001:DB8:A:B:1:2:3:4', '[2001:db8:a:b::99]', '2001:db8:a:b::7%eth0', ' 2001:db8:a:b:0:0:1.2.3.4 ']) {
      expect(networkKey(same)).toBe(net);
    }
    expect(networkKey('2001:db8:a:c::1')).not.toBe(net);
    expect(networkKey('::1')).toBe('0:0:0:0::/64');
    expect(networkKey('2001:db8::')).toBe('2001:db8:0:0::/64');
  });

  it('keeps IPv4 whole, and reads an IPv4-mapped address as IPv4', () => {
    expect(networkKey('203.0.113.7')).toBe('203.0.113.7');
    expect(networkKey('203.0.113.8')).not.toBe(networkKey('203.0.113.7'));
    expect(networkKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(networkKey('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it('keeps anything else as it came', () => {
    expect(networkKey(null)).toBe('unknown');
    expect(networkKey('  ')).toBe('unknown');
    expect(networkKey('not an address')).toBe('not an address');
  });
});
