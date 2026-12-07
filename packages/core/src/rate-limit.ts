import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * Fixed-window rate limiter in process memory.
 *
 * Correct for one process per service, which is how noergo runs. With replicas each
 * would keep its own counters and the effective limit would multiply; that is the day
 * this becomes a Postgres or Redis implementation of the same interface.
 *
 * Keys come in two kinds, each in its own table, so that one kind cannot crowd out the other:
 * - `rateLimit()`: a signed-in person, an agent connection or a token. Only someone
 *   with an account makes one.
 * - `rateLimitAnonymous()`: a key anyone can make by the thousand, such as a visitor's
 *   address. A flood of these never touches the counters of signed-in people.
 *
 * Keys are stored as a fixed-size digest, so a megabyte identifier costs the same few
 * bytes as a short one. Each table has a ceiling, and a full table never refuses anyone:
 * refusing new keys would let whoever fills it lock everyone else out. At the ceiling,
 * expired windows go first, then the windows nearest their end, down to 90% of it.
 * Evicting a window only forgets a count, and the count of the one who owns that key;
 * every limit here counts the caller itself, never a target. A flood of one-minute keys
 * evicts a one-hour window only in its last minute.
 */

export interface RateLimit {
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
}

export type RateLimitResult = { ok: true; remaining: number } | { ok: false; retryAfter: number };

const MAX_BUCKETS = 50_000;

interface Bucket {
  count: number;
  resetAt: number;
}

/** "login:…" keeps its readable prefix (up to 16 characters) for diagnosis. */
function keyOf(identifier: string): string {
  const cut = identifier.indexOf(':');
  const prefix = cut > 0 ? identifier.slice(0, Math.min(cut, 16)) : '';
  return `${prefix}:${createHash('sha256').update(identifier).digest('hex').slice(0, 32)}`;
}

class Windows {
  private readonly buckets = new Map<string, Bucket>();

  take(identifier: string, { limit, windowSeconds }: RateLimit, now: number): RateLimitResult {
    const key = keyOf(identifier);
    const bucket = this.buckets.get(key);
    if (bucket && now <= bucket.resetAt) {
      if (bucket.count >= limit) return { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
      bucket.count++;
      return { ok: true, remaining: limit - bucket.count };
    }
    if (!bucket && this.buckets.size >= MAX_BUCKETS) this.makeRoom(now);
    this.buckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return { ok: true, remaining: limit - 1 };
  }

  /** Down to 90% at once, so a flood pays for this sort once every few thousand keys. */
  private makeRoom(now: number): void {
    this.sweep(now);
    const excess = this.buckets.size - Math.floor(MAX_BUCKETS * 0.9);
    if (excess <= 0) return;
    const ending = [...this.buckets].sort((a, b) => a[1].resetAt - b[1].resetAt);
    for (let i = 0; i < excess; i++) this.buckets.delete(ending[i]![0]);
  }

  sweep(now: number): void {
    for (const [k, b] of this.buckets) if (now > b.resetAt) this.buckets.delete(k);
  }

  clear(): void {
    this.buckets.clear();
  }
}

const accounts = new Windows();
const anonymous = new Windows();

const sweeper = setInterval(() => {
  const now = Date.now();
  accounts.sweep(now);
  anonymous.sweep(now);
}, 5 * 60_000);
sweeper.unref?.();

/** Counts a request of a signed-in person, an agent connection or a token. */
export function rateLimit(identifier: string, limit: RateLimit): RateLimitResult {
  return accounts.take(identifier, limit, Date.now());
}

/** Counts a request by a key anyone can invent: a visitor's address (`networkKey`). */
export function rateLimitAnonymous(identifier: string, limit: RateLimit): RateLimitResult {
  return anonymous.take(identifier, limit, Date.now());
}

/**
 * The part of an address that one party controls, as the key of a limit: an IPv6 /64 (what
 * one subscriber, or one server, is given, so it never runs out of fresh addresses), or the
 * whole IPv4 address. An IPv4-mapped IPv6 address is its IPv4 address. Anything that is not
 * an address is kept as it came; nothing at all is 'unknown'.
 */
export function networkKey(address: string | null | undefined): string {
  let a = address?.trim() ?? '';
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
  const zone = a.indexOf('%');
  if (zone > 0 && isIP(a.slice(0, zone)) === 6) a = a.slice(0, zone);
  const version = isIP(a);
  if (version === 4) return a;
  if (version !== 6) return a || 'unknown';
  const groups = hextets(a);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

/** The eight 16-bit groups of a valid IPv6 address. */
function hextets(address: string): number[] {
  let text = address;
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const [b1, b2, b3, b4] = v4.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, v4.index)}${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`;
  }
  const [head, tail] = text.split('::') as [string, string | undefined];
  const front = head ? head.split(':') : [];
  const back = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array<string>(8 - front.length - back.length).fill('0');
  return [...front, ...zeros, ...back].map((g) => parseInt(g, 16));
}

/** Tests only. */
export function resetRateLimits(): void {
  accounts.clear();
  anonymous.clear();
}
