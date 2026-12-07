import type { ChangeRow, SharedLink } from '@noergo/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeStream, QUEUE_BYTES, type StreamSource } from '@/lib/change-stream';
import { subscribe } from '@/lib/live';
import { SHARED_STREAMS, sharedStreamHolders } from '@/lib/shared';

// lib/api reads the session through Auth.js, which does not load outside Next.
vi.mock('@/auth', () => ({ auth: async () => null }));

// lib/live keeps its hub on globalThis: one set here needs no database (no LISTEN connection).
const live = globalThis as { __noergoLive?: unknown };
beforeEach(() => {
  live.__noergoLive = { listener: { connected: true, close: async () => {} }, byWorkspace: new Map(), byUser: new Map() };
});

const ROW = 10_000;
const row = (seq: number): ChangeRow => ({ seq, op: 'x'.repeat(ROW), actorId: null, actor: null, createdAt: '', effects: [] });

/** A change log of `total` big rows (endless by default), read in pages of 50. */
function open(holder: StreamSource['holder'], total = Infinity) {
  const ac = new AbortController();
  let reads = 0;
  const res = changeStream(new Request('https://noergo.example/api/stream', { signal: ac.signal }), 0, {
    workspaceId: 'w',
    holder,
    read: async (since) => {
      reads++;
      const to = Math.min(since + 50, total);
      return { kind: 'changes', seq: Math.max(to, since), changes: Array.from({ length: Math.max(0, to - since) }, (_, i) => row(since + 1 + i)), more: to < total };
    },
    recheck: async () => true,
    recheckMs: 60_000,
  });
  return { res, abort: () => ac.abort(), reads: () => reads };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
};

/** The first chunk of a stream: `retry:` when it opened, the error event when it was refused. */
async function first(res: Response): Promise<string> {
  const { value } = await res.body!.getReader().read();
  return new TextDecoder().decode(value);
}

describe('changeStream', () => {
  it('a client that stops reading holds at most QUEUE_BYTES, and keeps its slot until it leaves', async () => {
    const holder = [['visitor', 1]] as const;
    const stalled = open(holder);
    await settle();
    const reads = stalled.reads();
    await settle();
    // The pump waits for the client instead of reading on: one page, cut at QUEUE_BYTES.
    expect(stalled.reads()).toBe(reads);
    expect(reads * 50 * ROW).toBeLessThan(QUEUE_BYTES * 4);
    expect(await first(open(holder).res)).toContain('too_many_streams');
    stalled.abort();
    const next = open(holder);
    expect(await first(next.res)).toMatch(/^retry: /);
    next.abort();
  });

  it('a client gone before the stream starts does not keep a slot', () => {
    const ac = new AbortController();
    ac.abort();
    const source: StreamSource = { workspaceId: 'w', holder: [['visitor', 1]], read: async () => ({ kind: 'reset' }), recheck: async () => true, recheckMs: 60_000 };
    changeStream(new Request('https://noergo.example/api/stream', { signal: ac.signal }), 0, source);
    const next = subscribe([['visitor', 1]], 'w', () => {});
    expect(next).not.toBeNull();
    next?.();
  });

  it('a client slower than the change log gets every change in order, without being cut off', async () => {
    const total = 300; // 3 MB of rows
    const stream = open([['visitor', 1]], total);
    const reader = stream.res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const seqs: number[] = [];
    while (seqs.length < total) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = text.indexOf('\n\n')) >= 0) {
        const id = /^id: (\d+)$/m.exec(text.slice(0, end));
        if (id) seqs.push(Number(id[1]));
        text = text.slice(end + 2);
      }
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(seqs).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    stream.abort();
  });
});

describe('caps on streams of shared links', () => {
  const link = (id: string) => ({ id }) as SharedLink;
  const visitor = (ip: string) => new Request('https://noergo.example/api/shared/t/stream', { headers: { 'x-real-ip': ip } });
  const take = (id: string, ip: string) => subscribe(sharedStreamHolders(link(id), visitor(ip)), 'w', () => {});

  it('one visitor holds a few on one link', () => {
    for (let i = 0; i < SHARED_STREAMS.visitorOnLink; i++) expect(take('a', '203.0.113.7')).not.toBeNull();
    expect(take('a', '203.0.113.7')).toBeNull();
    expect(take('a', '203.0.113.8')).not.toBeNull();
  });

  it('one visitor holds a few more on all links together, however many links they own', () => {
    for (let i = 0; i < SHARED_STREAMS.visitor; i++) expect(take(`l${i}`, '2001:db8:1:2::1')).not.toBeNull();
    expect(take('another', '2001:db8:1:2::1')).toBeNull();
    // Another address of the same /64 is the same visitor; someone else is not.
    expect(take('another', '2001:db8:1:2::2')).toBeNull();
    expect(take('another', '203.0.113.8')).not.toBeNull();
  });

  it('every visitor together holds a bounded number', () => {
    for (let i = 0; i < SHARED_STREAMS.all; i++) expect(take(`l${i}`, `10.0.${i >> 8}.${i & 255}`)).not.toBeNull();
    expect(take('one-more', '192.0.2.1')).toBeNull();
  });
});
