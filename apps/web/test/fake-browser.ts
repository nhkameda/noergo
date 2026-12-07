import type { Pending } from '@/components/workspace/model';
import type { NoteDto } from '@noergo/core/dto';
import type { OpOutcome } from '@noergo/core/ops/execute';
import type { Op } from '@noergo/core/ops/schema';
import type { Snapshot } from '@noergo/core/read';
import { diff_match_patch } from 'diff-match-patch';
import { vi } from 'vitest';

/**
 * What the workspace store needs from a browser, without one: IndexedDB (through a mock of
 * idb-keyval, whose module the test replaces with `idbKeyval`), fetch, EventSource and the
 * online and offline events. A server applies body patches as packages/core does (exactly,
 * then fuzzily, a conflict when a hunk fails), a whole body only over the version it names,
 * and keeps a receipt per opId it applied.
 */

/** IndexedDB, shared by every store of a test: a reload is a new store over the same map. */
export const idb = new Map<string, unknown>();
export const idbOpened = { count: 0 };

export const idbKeyval = {
  createStore: () => {
    idbOpened.count++;
    return {};
  },
  get: async (k: string) => structuredClone(idb.get(k)),
  set: async (k: string, v: unknown) => void idb.set(k, structuredClone(v)),
  del: async (k: string) => void idb.delete(k),
  keys: async () => [...idb.keys()],
};

const dmp = new diff_match_patch();
const T = '2026-12-07T12:00:00.000Z';

export const BOARD = '00000000-0000-4000-8000-0000000000b1';
export const LANE = '00000000-0000-4000-8000-0000000000a1';
export const NOTE = '00000000-0000-4000-8000-000000000001';
export const OTHER = '00000000-0000-4000-8000-000000000002';

export function noteDto(id: string, body: string, version = 1): NoteDto {
  return {
    id,
    laneId: LANE,
    position: id === NOTE ? 'a0' : 'a1',
    kind: 'text',
    title: id === NOTE ? 'First' : 'Second',
    body,
    excerpt: body.slice(0, 200),
    bodyLength: body.length,
    url: null,
    attachmentId: null,
    image: null,
    color: null,
    tags: [],
    doneAt: null,
    dueAt: null,
    collapsed: false,
    version,
    createdBy: null,
    updatedBy: null,
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  };
}

export class FakeServer {
  notes = new Map<string, NoteDto>();
  seq = 1;
  receipts = new Map<string, OpOutcome>();
  /** Every opId that reached the server, in order (replays included). */
  received: string[] = [];
  /**
   * up: answers. down: unreachable, nothing arrives. lost: applies, and the answer never
   * comes back. A number: answers that status to /api/ops without applying.
   */
  mode: 'up' | 'down' | 'lost' | number = 'up';
  /** What GET /api/auth/session answers about the person. */
  session: 'signed-in' | 'none' = 'signed-in';
  /** The largest POST /api/ops it reads, in UTF-8 bytes (the server's 2 MB, or a proxy's less): larger answers 413. */
  maxBytes = 2 * 1024 * 1024;
  /** Each POST /api/ops that arrived: its size in bytes and its opIds, a refused one too. */
  requests: Array<{ bytes: number; opIds: string[]; status: number }> = [];

  constructor(bodies: Record<string, string> = { [NOTE]: '' }) {
    for (const [id, body] of Object.entries(bodies)) this.notes.set(id, noteDto(id, body));
  }

  body(id = NOTE): string | undefined {
    return this.notes.get(id)?.body;
  }

  /** Someone else (an agent, another device) writes the body. */
  write(id: string, body: string) {
    const cur = this.notes.get(id)!;
    this.notes.set(id, { ...cur, body, bodyLength: body.length, version: cur.version + 1 });
    this.seq++;
  }

  snapshot(): Snapshot {
    return {
      seq: this.seq,
      inboxLaneId: LANE,
      boards: [{ id: BOARD, title: 'Board', color: null, icon: null, background: null, position: 'a0', version: 1, updatedAt: T, deletedAt: null }],
      lanes: [{ id: LANE, boardId: BOARD, title: 'Lane', color: null, cover: null, url: null, description: '', mapLayout: 'balanced', position: 'a0', version: 1, updatedAt: T, deletedAt: null }],
      notes: [...this.notes.values()],
      links: [],
      layouts: [],
    };
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (this.mode === 'down') throw new TypeError('Failed to fetch');
    if (url === '/api/auth/session') return Response.json(this.session === 'signed-in' ? { user: { id: 'someone' } } : null);
    if (url.endsWith('/snapshot')) return Response.json(this.snapshot());
    if (url.includes('/notes/')) {
      if (typeof this.mode === 'number') return new Response(null, { status: this.mode });
      const note = this.notes.get(decodeURIComponent(url.slice(url.lastIndexOf('/') + 1)));
      return note ? Response.json({ note, lane: { id: LANE, title: 'Lane' }, board: { id: BOARD, title: 'Board' }, outgoing: [], incoming: [] }) : new Response(null, { status: 404 });
    }
    if (url.endsWith('/ops')) {
      if (typeof this.mode === 'number') return Response.json({ error: { code: 'x', message: 'x' } }, { status: this.mode });
      const text = String(init?.body);
      const { ops } = JSON.parse(text) as { ops: Array<{ opId: string; op: Op }> };
      const bytes = new TextEncoder().encode(text).length;
      const status = bytes > this.maxBytes ? 413 : 200;
      this.requests.push({ bytes, opIds: ops.map((o) => o.opId), status });
      if (status === 413) return Response.json({ error: { code: 'too_large', message: 'too large' } }, { status });
      const results = ops.map(({ opId, op }) => {
        this.received.push(opId);
        return this.receipts.get(opId) ?? this.apply(opId, op);
      });
      if (this.mode === 'lost') throw new TypeError('network connection was lost');
      return Response.json({ results });
    }
    return new Response(null, { status: 404 });
  };

  private apply(opId: string, op: Op): OpOutcome {
    if (op.type === 'note.create') {
      this.notes.set(op.id, { ...noteDto(op.id, op.body ?? ''), title: op.title, laneId: op.laneId, ...(op.place && 'position' in op.place ? { position: op.place.position } : {}) });
      return this.applied(opId, op.id);
    }
    if (op.type !== 'note.update' || (op.bodyPatch === undefined && op.body === undefined)) throw new Error(`the fake server does not know ${op.type}`);
    const cur = this.notes.get(op.id);
    if (!cur) return { opId, status: 'rejected', error: { code: 'not_found', message: 'not found' } };
    const conflict: OpOutcome = { opId, status: 'conflict', error: { code: 'version_conflict', message: 'changed', details: { currentVersion: cur.version, current: cur } } };
    // A whole body applies only over the version it names.
    if (op.body !== undefined && op.body !== cur.body && op.baseVersion !== cur.version) return conflict;
    const [text, ok] = op.body !== undefined ? [op.body, []] : dmp.patch_apply(dmp.patch_fromText(op.bodyPatch!), cur.body!);
    if (ok.some((a) => !a)) return conflict;
    if (text === cur.body) return { opId, status: 'applied', seq: null, result: { id: cur.id, version: cur.version, unchanged: true }, effects: [] };
    this.notes.set(op.id, { ...cur, body: text, bodyLength: text.length, version: cur.version + 1 });
    return this.applied(opId, op.id);
  }

  private applied(opId: string, id: string): OpOutcome {
    const note = this.notes.get(id)!;
    const outcome: OpOutcome = { opId, status: 'applied', seq: ++this.seq, result: { id, version: note.version }, effects: [{ kind: 'note', data: note }] };
    this.receipts.set(opId, outcome);
    return outcome;
  }
}

export class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  /** The stream opened last, for a test to send it events. */
  static last: FakeEventSource | null = null;
  readyState = 1;
  constructor(readonly url: string) {
    super();
    FakeEventSource.last = this;
  }
  close() {
    this.readyState = 2;
  }
}

/**
 * BroadcastChannel among the tabs of one browser: a message reaches every other channel of
 * its name open when it was posted, a moment later, unless that one closed meanwhile.
 */
export class FakeBroadcastChannel extends EventTarget {
  static readonly open = new Set<FakeBroadcastChannel>();
  /** Every message posted, by any channel. */
  static readonly posted: unknown[] = [];
  private closed = false;
  constructor(readonly name: string) {
    super();
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data: unknown) {
    if (this.closed) throw new DOMException('closed', 'InvalidStateError');
    FakeBroadcastChannel.posted.push(structuredClone(data));
    for (const to of FakeBroadcastChannel.open) {
      if (to === this || to.name !== this.name) continue;
      setTimeout(() => {
        if (!to.closed) to.dispatchEvent(new MessageEvent('message', { data: structuredClone(data) }));
      });
    }
  }
  close() {
    this.closed = true;
    FakeBroadcastChannel.open.delete(this);
  }
}

/** The page's network: online or not, as navigator.onLine and the events say. */
export const net = {
  setOnline(on: boolean) {
    (globalThis.navigator as { onLine: boolean }).onLine = on;
    window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  },
};

type LockCallback = (lock: { name: string; mode: 'exclusive' } | null) => unknown;

/**
 * navigator.locks, exclusive mode only, shared by every store of a test as by the tabs of
 * one browser. A lock is held until its callback's promise settles; waiting requests get it
 * in turn; one with ifAvailable gets null at once while it is held.
 */
export class FakeLocks {
  readonly held = new Set<string>();
  private waiting = new Map<string, Array<() => void>>();

  request(name: string, a: { ifAvailable?: boolean } | LockCallback, b?: LockCallback): Promise<unknown> {
    const options = typeof a === 'function' ? {} : a;
    const callback = (typeof a === 'function' ? a : b)!;
    if (!this.held.has(name)) return this.grant(name, callback);
    if (options.ifAvailable) return Promise.resolve().then(() => callback(null));
    return new Promise((resolve, reject) => {
      const queue = this.waiting.get(name) ?? [];
      queue.push(() => this.grant(name, callback).then(resolve, reject));
      this.waiting.set(name, queue);
    });
  }

  private async grant(name: string, callback: LockCallback): Promise<unknown> {
    this.held.add(name);
    try {
      return await callback({ name, mode: 'exclusive' });
    } finally {
      const next = this.waiting.get(name)?.shift();
      if (next) next();
      else this.held.delete(name);
    }
  }
}

/** A browser around `server`, empty IndexedDB; with Web Locks and BroadcastChannel unless told otherwise. */
export function fakeBrowser(server: FakeServer, { locks = true, broadcast = true }: { locks?: boolean; broadcast?: boolean } = {}) {
  idb.clear();
  idbOpened.count = 0;
  FakeEventSource.last = null;
  FakeBroadcastChannel.open.clear();
  FakeBroadcastChannel.posted.length = 0;
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true, ...(locks ? { locks: new FakeLocks() } : {}) });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('BroadcastChannel', broadcast ? FakeBroadcastChannel : undefined);
  vi.stubGlobal('indexedDB', {});
  vi.stubGlobal('fetch', server.fetch);
}

/** The ops kept on the device for `user`: every tab's queue, and the one shared before tabs had their own. */
export function queuedOn(user = 'u1'): Pending[] {
  return [...idb].filter(([k]) => k === `queue:${user}` || k.startsWith(`queue:${user}:`)).flatMap(([, v]) => v as Pending[]);
}

/** The keys of `user`'s queues in IndexedDB. */
export const queueKeys = (user = 'u1') => [...idb.keys()].filter((k) => k === `queue:${user}` || k.startsWith(`queue:${user}:`));

/** Lets promises, IndexedDB and fetch run until `done` holds. */
export async function until(done: () => boolean, what = 'condition') {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A textarea, as BodySync sees it. */
export function field(value: string) {
  return {
    value,
    replace(_before: string, after: string) {
      this.value = after;
    },
  };
}
