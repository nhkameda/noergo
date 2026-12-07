import { rateLimit, resetRateLimits } from '@noergo/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedRequest, visitorKey } from '@/lib/shared';

// lib/api reads the session through Auth.js, which does not load outside Next.
vi.mock('@/auth', () => ({ auth: async () => null }));

const visit = (headers: Record<string, string>) => new Request('https://noergo.example/api/shared/x/snapshot', { headers });

describe('limits of shared links', () => {
  beforeEach(() => resetRateLimits());

  it('a flood of bad tokens from many addresses leaves signed-in people their limits', async () => {
    // More addresses than the limiter's table holds (50,000).
    for (let i = 0; i < 60_000; i++) {
      await sharedRequest(visit({ 'x-real-ip': `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` }), 'not-a-token', 'snapshot', 60);
    }
    expect(rateLimit('ops:someone', { limit: 240, windowSeconds: 60 }).ok).toBe(true);
  });

  it('one IPv6 /64 is one visitor', () => {
    const one = visitorKey(visit({ 'x-real-ip': '2001:db8:1:2::a' }));
    expect(visitorKey(visit({ 'x-real-ip': '2001:db8:1:2:ffff:ffff:ffff:ffff' }))).toBe(one);
    expect(visitorKey(visit({ 'x-real-ip': '2001:db8:1:3::a' }))).not.toBe(one);
  });

  it('counts by X-Real-IP only, never by what the client puts in X-Forwarded-For', () => {
    expect(visitorKey(visit({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' }))).toBe('203.0.113.7');
    const forged = ['198.51.100.1', '198.51.100.2, 203.0.113.7'].map((xff) => visitorKey(visit({ 'x-forwarded-for': xff })));
    expect(forged).toEqual(['unknown', 'unknown']);
  });
});
