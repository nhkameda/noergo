import { cursorSeq, networkKey, rateLimitAnonymous, resolveShare, shareCursor, shareIdOfToken, shareToken, type SharedLink } from '@noergo/core';
import { apiError } from './api';
import { PUBLIC_URL } from './env';

const secret = () => process.env.AUTH_SECRET ?? '';

/** The live link behind a token from a URL, or null: not ours, turned off, or its target gone. */
export async function linkOf(token: string): Promise<SharedLink | null> {
  const id = shareIdOfToken(secret(), token);
  return id ? resolveShare(id) : null;
}

/** What the owner copies. Without a language: the visitor lands in their own (src/proxy.ts). */
export const shareUrl = (shareId: string) => `${PUBLIC_URL}/s/${shareToken(secret(), shareId)}`;

/** The signed place in the change log a link's stream resumes from (core shareCursor). */
export const cursorOf = (link: SharedLink, seq: number) => shareCursor(secret(), link.id, seq);

/** The seq a link's stream starts after: Last-Event-ID on a reconnect, ?since= first; only cursors we signed. */
export function sharedStart(req: Request, link: SharedLink): number | null {
  const raw = req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('since') ?? '';
  return cursorSeq(secret(), link.id, raw);
}

/**
 * Who a visitor is for the limits of people without an account (a link is opened by anyone
 * holding it): their address as the reverse proxy saw it, an IPv6 one by its /64
 * (core networkKey). The proxy must set X-Real-IP itself, never pass on the client's
 * (docker/Caddyfile does; any other proxy must too). Never X-Forwarded-For: its first
 * entry is whatever the client sent. Without X-Real-IP every visitor is one.
 */
export function visitorKey(req: Request): string {
  return networkKey(req.headers.get('x-real-ip'));
}

/** The link of an API request under /api/shared/<token>, rate-limited per link and visitor; or the answer to give instead. */
export async function sharedRequest(req: Request, token: string, kind: string, limit: number): Promise<{ link: SharedLink } | { error: Response }> {
  const key = visitorKey(req);
  const tries = rateLimitAnonymous(`shared:${kind}:${key}`, { limit: limit * 4, windowSeconds: 60 });
  if (!tries.ok) return { error: apiError('rate_limited', 'too many requests', { retryAfter: tries.retryAfter }) };
  const link = await linkOf(token);
  // A wrong token, a link turned off and a target in the trash look the same.
  if (!link) return { error: apiError('not_found', 'this link is not available') };
  const limited = rateLimitAnonymous(`shared:${kind}:${link.id}:${key}`, { limit, windowSeconds: 60 });
  if (!limited.ok) return { error: apiError('rate_limited', 'too many requests', { retryAfter: limited.retryAfter }) };
  return { link };
}

/**
 * Live streams of shared links one process holds open: per visitor on one link and on all
 * links together, per link, and in all. One person with many links of their own could
 * otherwise hold thousands. Past a cap the stream answers `too_many_streams` and the page
 * tries again a minute later. A visitor who stops reading keeps the slot until the
 * connection ends (lib/change-stream), so these caps also bound the memory streams hold.
 */
export const SHARED_STREAMS = { visitorOnLink: 8, visitor: 16, link: 200, all: 500 } as const;

/** The holders a stream through a link counts against (lib/live subscribe). */
export function sharedStreamHolders(link: SharedLink, req: Request): ReadonlyArray<readonly [key: string, max: number]> {
  const visitor = visitorKey(req);
  return [
    [`share:${link.id}:${visitor}`, SHARED_STREAMS.visitorOnLink],
    [`share-visitor:${visitor}`, SHARED_STREAMS.visitor],
    [`share:${link.id}`, SHARED_STREAMS.link],
    ['share', SHARED_STREAMS.all],
  ];
}
