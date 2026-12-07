import type { NoteDto } from '@noergo/core/dto';
import { newId } from '@noergo/core/ids';
import { LIMITS } from '@noergo/core/limits';
import type { OpOutcome } from '@noergo/core/ops/execute';
import { opSchema, type Op } from '@noergo/core/ops/schema';
import { between } from '@noergo/core/position';
import type { ChangeRow, NoteDetail, SearchHit, Snapshot } from '@noergo/core/read';
import { createStore, del, get, keys, set, type UseStore } from 'idb-keyval';
import { applyEffects, captureLane, fromSnapshot, locate, mergeQueues, notesByLane, toSnapshot, withFolds, withFullNote, withPending, type Data, type Pending } from './model';

/**
 * The browser side of the sync protocol (docs/architecture.md, "Live sync"):
 *
 *   snapshot ─► confirmed state ◄─ effects of our ops (POST /api/ops)
 *                     ▲          ◄─ effects of everyone's ops (GET /api/stream, SSE)
 *                     └─ + pending ops laid over it = what the screen shows
 *
 * Ops carry an opId and are retried until the server answers; a repeated opId gets its
 * stored receipt, so a retry never applies twice. Pending ops and the last confirmed
 * state are kept in IndexedDB per user: the board opens instantly and survives being
 * offline. Signing out clears it, in every tab of this person (told on a BroadcastChannel);
 * a session that ends by itself keeps the pending ops.
 *
 * Each tab keeps its pending ops under its own key (`queue:<user>:<tab>`), with a Web Lock
 * of that name held while it runs: tabs never overwrite each other's, and a tab that boots
 * takes over the queues whose lock is free, the ones a closed or crashed tab left.
 */

export type Connection = 'loading' | 'live' | 'connecting' | 'offline';

export interface Notice {
  id: number;
  tone: 'info' | 'error';
  /** Key under app.notices in the message catalogue. */
  key: string;
  values?: Record<string, string | number>;
  /** Offered as "Undo" on the notice. */
  undo?: () => void;
}

/** An entity an agent just touched: the screen lights it up for a moment. */
export interface AgentMark {
  label: string;
  at: number;
  /** Created by the agent (it enters with its halo), not just changed. */
  fresh: boolean;
}

/** How long a mark lasts, and "… is writing" after the agent's last change. */
export const AGENT_MARK_MS = 4000;
export const AGENT_WRITING_MS = 5000;

export interface WorkspaceState {
  data: Data | null;
  /** By entity id (note, thought, link, board). A thought is marked too when its ideas change. */
  agentMarks: ReadonlyMap<string, AgentMark>;
  /** The agent writing now, shown until a few seconds after its last change. */
  agentWriting: string | null;
  /** An agent wrote here since the page opened (the map then offers "Follow the agent"). */
  agentSeen: boolean;
  connection: Connection;
  /** Ops made here that the server has not confirmed yet. */
  unsynced: number;
  notices: readonly Notice[];
  canUndo: boolean;
  canRedo: boolean;
}

export type Outcome = OpOutcome | { opId: string; status: 'dropped' };

interface Step {
  undo: Op[];
  redo: Op[];
}

/** Below the server's limit on a request, 2 MB of UTF-8: a request is measured as it travels. */
const MAX_BATCH_BYTES = 1_500_000;
/** A Chinese character is 3 bytes on the wire and 1 in a string's length. */
const utf8 = new TextEncoder();
const MAX_BATCH_OPS = 50;
const UNDO_DEPTH = 100;
const CACHE_VERSION = 1;
const DAY = 86_400_000;
/** A restored op queued longer ago than this is not sent, unless it creates: its receipt may be gone (LIMITS.receiptDays). */
const SEND_WITHIN_MS = (LIMITS.receiptDays - 1) * DAY;

/** Notices that say where someone's text went: two sentences, read once, so they stay longer. */
const SLOW_READS = new Set<string>(['offlineCopy', 'offlineTooOldCopy', 'offlineTooOld']);

const jitter = (ms: number) => ms / 2 + Math.random() * (ms / 2);

/** Where the workspace comes from: one's own, or what a shared link opens. */
export interface StoreSource {
  /** '/api', or '/api/shared/<token>' for a link. */
  api: string;
  /** Kept in IndexedDB: one's own workspace only. A shared one is someone else's. */
  cache: boolean;
  /** A link that only shows: no write leaves this page. */
  readOnly: boolean;
}

const OWN: StoreSource = { api: '/api', cache: true, readOnly: false };

/** Words the store writes into the workspace itself. Workspace hands it the catalogue's. */
export interface StoreWords {
  /** The title of a new note that keeps text which could not go into its own. */
  offlineCopy: (title: string) => string;
}

const ENGLISH: StoreWords = { offlineCopy: (title) => `${title} (offline copy)` };

export class WorkspaceStore {
  private confirmed: Data | null = null;
  private pending: Pending[] = [];
  private state: WorkspaceState = { data: null, agentMarks: new Map(), agentWriting: null, agentSeen: false, connection: 'loading', unsynced: 0, notices: [], canUndo: false, canRedo: false };
  private listeners = new Set<() => void>();
  private waiters = new Map<string, (o: Outcome) => void>();
  /** Pending ops that have gone out at least once: the server may hold them, answered or not. */
  private sent = new Set<string>();
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private es: EventSource | null = null;
  private sending = false;
  private sendAttempt = 0;
  private streamAttempt = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private idb: UseStore | null = null;
  private running = false;
  private noticeSeq = 0;
  /** A link's stream resumes only from a place the server signed: the snapshot's, then each event's id. */
  private cursor: string | null = null;
  /** On a link that only shows, what the visitor folded or opened: their own look, never sent. */
  private folds = new Map<string, boolean>();
  /** This page's own name among the tabs of this browser. */
  private readonly tab = newId();
  /** Lets go of this tab's lock (held from boot until stop). */
  private unlock: (() => void) | null = null;
  /** Ops taken from the device and not yet checked for age (checkRestored): none goes out before. */
  private restored = new Set<string>();
  /** The titles of the notes restored body edits change, as this device knew them: a note may be gone by the answer. */
  private titles = new Map<string, string>();
  /** The most one request carries. Halved for good each time one is refused as too large: a proxy may take less than the server. */
  private batchBytes = MAX_BATCH_BYTES;
  /** Where a tab that signs this person out tells the others (one's own workspace only). Open until then, stopped or not. */
  private channel: BroadcastChannel | null = null;
  /** This person signed out on this browser: nothing of theirs is written to the device again. */
  private gone = false;

  constructor(
    private readonly userId: string,
    private readonly onSignedOut: () => void,
    private readonly source: StoreSource = OWN,
    private readonly words: StoreWords = ENGLISH,
  ) {}

  /** The prefix of every request this workspace makes ('/api' for one's own). */
  get api(): string {
    return this.source.api;
  }

  get readOnly(): boolean {
    return this.source.readOnly;
  }

  private get shared(): boolean {
    return this.source.api !== OWN.api;
  }

  // ───────────────────────────── React binding

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = () => this.state;

  private emit(patch: Partial<WorkspaceState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private recompute() {
    const data = this.confirmed ? withPending(this.confirmed, this.pending) : null;
    this.emit({
      data: data && this.folds.size ? withFolds(data, this.folds) : data,
      unsynced: this.pending.length,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    });
  }

  // ───────────────────────────── lifecycle

  /** Safe to call again after stop() (React runs effects twice in development). */
  start() {
    if (this.running || this.gone) return;
    this.running = true;
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    if (this.source.cache && !this.channel) {
      this.channel = signOutChannel();
      this.channel?.addEventListener('message', this.onSignOut);
    }
    void this.boot();
  }

  stop() {
    this.running = false;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    this.closeStream();
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    this.cacheTimer = null;
    // A stopped store sends nothing more: the next one to boot (in this page or another) takes its queue.
    this.unlock?.();
    this.unlock = null;
  }

  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.running) fn();
    }, ms);
    this.timers.add(t);
  }

  private async boot() {
    const idb = this.source.cache ? openCache() : null;
    if (idb) {
      try {
        // Held before this tab's key is first written, so no other tab takes it for a closed one's.
        await this.lockTab();
        const all = (await keys(idb)).map(String);
        // One person's notes must not linger for the next person on this browser.
        for (const k of all) if (!ownKey(k, this.userId)) await del(k, idb);
        const snap = await get<{ v: number; snapshot: Snapshot }>(`snap:${this.userId}`, idb);
        if (!this.running) return;
        this.idb = idb;
        await this.adopt(idb, all);
        if (!this.running) return;
        if (snap?.v === CACHE_VERSION && !this.confirmed) this.confirmed = fromSnapshot(snap.snapshot);
        this.checkRestored();
        this.recompute();
      } catch {
        this.idb = null; // private browsing, quota: carry on without the cache
      }
    }
    await this.reload();
  }

  private get queueKey(): string {
    return `queue:${this.userId}:${this.tab}`;
  }

  /**
   * Holds this tab's lock until stop(); the browser lets it go when the page goes away, a
   * crash included. Never refused: without Web Locks every queue is taken (see adopt).
   */
  private lockTab(): Promise<void> {
    const locks = webLocks();
    if (!locks || this.unlock) return Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    this.unlock = release;
    return new Promise<void>((granted) => {
      locks
        .request(this.queueKey, () => {
          granted();
          return held;
        })
        .catch(() => granted());
    });
  }

  /**
   * Takes over what tabs that are gone left unsent: `queue:<user>` (written before each tab
   * had its own) and every `queue:<user>:<tab>` whose lock no tab holds. A tab still open
   * holds its lock and keeps its queue. Each queue is taken under its lock, so two tabs
   * booting at once never both take it, and is written under this tab's key before it is
   * deleted: a crash in between sends an op twice (its receipt answers) rather than never.
   * Without Web Locks every queue is taken, an open tab's too: a double send is harmless.
   */
  private async adopt(idb: UseStore, all: readonly string[]) {
    const legacy = `queue:${this.userId}`;
    for (const k of all) {
      if (k !== legacy && (!k.startsWith(`${legacy}:`) || k === this.queueKey)) continue;
      await whileFree(k, async () => {
        const queue = await get<Pending[]>(k, idb);
        // Stopped meanwhile (signed out in another tab): the queue stays where it was.
        if (!this.running) return;
        if (Array.isArray(queue) && queue.length) {
          const now = Date.now();
          const taken = queue.map((p) => ({ ...p, at: typeof p.at === 'number' ? p.at : now }));
          for (const p of taken) {
            this.restored.add(p.opId);
            this.sent.add(p.opId); // it may have gone out before: never revised
          }
          this.pending = mergeQueues(taken, this.pending);
          await set(this.queueKey, this.pending, idb);
        }
        await del(k, idb);
      });
    }
  }

  /** Fetches a fresh snapshot, then follows the live stream from its seq. */
  private async reload() {
    this.closeStream();
    if (!navigator.onLine) {
      this.emit({ connection: 'offline' });
      return;
    }
    this.emit({ connection: this.confirmed ? 'connecting' : 'loading' });
    let res: Response;
    try {
      res = await fetch(`${this.api}/snapshot`, { credentials: 'same-origin', cache: 'no-store' });
    } catch {
      this.emit({ connection: 'offline' });
      this.later(() => void this.reload(), jitter(Math.min(30_000, 2000 * 2 ** this.streamAttempt++)));
      return;
    }
    if (!this.running) return;
    // A shared link turned off, or its board in the trash, answers 404: the page says so.
    if (res.status === 401 || (this.shared && res.status === 404)) return this.signedOut();
    if (!res.ok) {
      this.emit({ connection: 'connecting' });
      this.later(() => void this.reload(), jitter(Math.min(60_000, 2000 * 2 ** this.streamAttempt++)));
      return;
    }
    const snap = (await res.json()) as Snapshot & { cursor?: string };
    this.cursor = snap.cursor ?? null;
    this.confirmed = fromSnapshot(snap);
    this.checkRestored();
    this.recompute();
    this.saveCacheSoon();
    this.openStream();
    void this.flush();
  }

  private onOnline = () => {
    if (!this.confirmed) {
      void this.reload();
    } else {
      // The old stream may be stuck retrying, or may have survived a short drop without
      // ever firing "open" again: a new one resumes from seq and reports itself live.
      this.closeStream();
      this.openStream();
    }
    void this.flush();
  };

  private onOffline = () => this.emit({ connection: 'offline' });

  /**
   * The session ended (it expired, every session was signed out, the account was blocked)
   * or a link closed. The workspace leaves this device; the edits not sent yet stay under
   * this person's key, and go out when they sign in here again. boot() deletes them if
   * someone else does.
   */
  private signedOut() {
    // Signed out in another tab first: it was told to forget, and it already left.
    if (this.gone) return;
    // The lock stays until the last write: a tab booting meanwhile would take the queue, then find it again.
    const unlock = this.unlock;
    this.unlock = null;
    this.stop();
    void this.keepQueueOnly().finally(() => {
      unlock?.();
      this.onSignedOut();
    });
  }

  private async keepQueueOnly() {
    if (!this.source.cache || this.gone) return;
    const idb = this.idb ?? openCache();
    if (!idb) return;
    try {
      // Written once more and awaited, so the newest queue is stored before the page leaves.
      await Promise.all([del(`snap:${this.userId}`, idb), this.pending.length ? set(this.queueKey, this.pending, idb) : del(this.queueKey, idb)]);
    } catch {
      // private browsing, quota
    } finally {
      // Told meanwhile that this person signed out: that write is undone.
      if (this.gone) await this.forget(false);
    }
  }

  /**
   * The sign-out button, on this page, once the server forgot the session (told before,
   * another tab would go to the sign-in page while the cookie still lives, and be sent back
   * into the workspace). Nothing of the workspace stays on this device: this page stops,
   * this person's other tabs are told to stop and forget theirs, and the queues of every
   * tab go. The message says only whose session ended.
   */
  async signOutHere() {
    if (!this.source.cache || this.gone) return;
    const channel = this.channel ?? signOutChannel();
    try {
      channel?.postMessage({ signedOut: this.userId } satisfies SignOutMessage);
    } catch {
      // closed: the other tabs learn it from their next request (401)
    }
    if (channel !== this.channel) channel?.close();
    await this.forget(true);
  }

  /**
   * How many changes of this person no server has confirmed: this tab's, and those stored
   * on this device by its other tabs, open or closed. Each op once. Signing out drops them all.
   */
  async unsentCount(): Promise<number> {
    const ops = new Set(this.pending.map((p) => p.opId));
    const idb = this.source.cache && !this.gone ? (this.idb ?? openCache()) : null;
    if (!idb) return ops.size;
    try {
      for (const k of (await keys(idb)).map(String)) {
        // This tab's own key holds what `pending` already does, maybe older.
        if (!ownKey(k, this.userId) || k.startsWith('snap:') || k === this.queueKey) continue;
        const queue = await get<Pending[]>(k, idb);
        if (Array.isArray(queue)) for (const p of queue) ops.add(p.opId);
      }
    } catch {
      // nothing stored, private browsing
    }
    return ops.size;
  }

  /** Another tab signed this person out: this one stops, forgets what it cached and leaves. */
  private onSignOut = (e: MessageEvent<unknown>) => {
    const data = e.data as Partial<SignOutMessage> | null;
    if (data?.signedOut !== this.userId || this.gone) return;
    const here = this.running;
    void this.forget(false).finally(() => {
      // A store already leaving by itself (a 401) goes on its own; a stopped one has no page to leave.
      if (here) this.onSignedOut();
    });
  };

  /**
   * From now on nothing of this person is written here: the store stops for good, and its
   * snapshot and queue are deleted (every tab's queue, for the button). The lock is let go
   * after, so no tab takes the queue in between. A write already started lands first:
   * IndexedDB runs them in the order they began.
   */
  private async forget(everyTab: boolean) {
    this.gone = true;
    const unlock = this.unlock;
    this.unlock = null;
    this.stop();
    this.channel?.close();
    this.channel = null;
    const idb = this.idb ?? openCache();
    this.idb = null;
    try {
      if (idb) {
        const mine = everyTab ? (await keys(idb)).map(String).filter((k) => ownKey(k, this.userId)) : [`snap:${this.userId}`, this.queueKey];
        await Promise.all(mine.map((k) => del(k, idb)));
      }
    } catch {
      // nothing cached, private browsing
    } finally {
      unlock?.();
    }
  }

  // ───────────────────────────── live stream

  private openStream() {
    if (this.es || !this.confirmed || !this.running) return;
    const since = this.shared ? encodeURIComponent(this.cursor ?? '') : String(this.confirmed.seq);
    const es = new EventSource(`${this.api}/stream?since=${since}`);
    this.es = es;
    es.addEventListener('open', () => {
      this.streamAttempt = 0;
      this.emit({ connection: 'live' });
    });
    es.addEventListener('change', (e) => {
      if (!this.confirmed) return;
      const row = JSON.parse((e as MessageEvent<string>).data) as ChangeRow;
      if (row.seq <= this.confirmed.seq) return;
      if (row.seq !== this.confirmed.seq + 1) {
        void this.reload(); // a gap: never guess, start over from a snapshot
        return;
      }
      this.confirmed = applyEffects(this.confirmed, row.effects, row.seq);
      if (this.shared) this.cursor = (e as MessageEvent<string>).lastEventId || this.cursor;
      this.recompute();
      if (row.actor?.kind === 'agent' || row.actor?.kind === 'token') this.agentChanged(row, row.actor.label);
      this.saveCacheSoon();
    });
    es.addEventListener('reset', () => void this.reload());
    es.addEventListener('signed-out', () => this.signedOut());
    es.addEventListener('error', (e) => {
      if (e instanceof MessageEvent && e.data) {
        // Our own error event: this person holds too many streams. Try again later.
        this.closeStream();
        this.emit({ connection: 'connecting' });
        this.later(() => this.openStream(), jitter(60_000));
        return;
      }
      if (es.readyState === EventSource.CLOSED) {
        // The browser gave up (an HTTP error, not a dropped connection): find out why.
        this.closeStream();
        this.emit({ connection: navigator.onLine ? 'connecting' : 'offline' });
        this.later(() => void this.recheck(), jitter(Math.min(60_000, 2000 * 2 ** this.streamAttempt++)));
      } else {
        this.emit({ connection: navigator.onLine ? 'connecting' : 'offline' }); // it retries by itself, with Last-Event-ID
      }
    });
  }

  // ───────────────────────────── agents at work

  private agentChanged(row: ChangeRow, label: string) {
    const at = Date.now();
    const created = row.op.endsWith('.create');
    const marks = new Map(this.state.agentMarks);
    const mark = (id: string, fresh: boolean) => marks.set(id, { label, at, fresh: fresh || (marks.get(id)?.fresh ?? false) });
    for (const e of row.effects) {
      if (e.kind === 'layout' || e.kind === 'layout.removed') continue;
      mark(e.data.id, created);
      if (e.kind === 'note') mark(e.data.laneId, false);
    }
    this.emit({ agentMarks: marks, agentWriting: label, agentSeen: true });
    this.later(() => this.expireAgentMarks(), AGENT_MARK_MS + 50);
    this.later(() => this.expireAgentMarks(), AGENT_WRITING_MS + 50);
  }

  private expireAgentMarks() {
    const now = Date.now();
    const all = [...this.state.agentMarks.values()];
    const last = all.reduce((t, m) => Math.max(t, m.at), 0);
    const marks = new Map([...this.state.agentMarks].filter(([, m]) => now - m.at < AGENT_MARK_MS));
    this.emit({ agentMarks: marks, agentWriting: now - last < AGENT_WRITING_MS ? this.state.agentWriting : null });
  }

  private closeStream() {
    this.es?.close();
    this.es = null;
  }

  /** After the stream failed for good: signed out, or just retry from where it stopped. */
  private async recheck() {
    // A link has no session to ask about: a fresh snapshot tells whether it still opens.
    if (this.shared) return void this.reload();
    try {
      const res = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
      const session = res.ok ? ((await res.json()) as { user?: unknown } | null) : null;
      if (!this.running) return;
      if (res.ok && !session?.user) return this.signedOut();
    } catch {
      // offline: the online event brings it back
      return;
    }
    this.openStream();
  }

  // ───────────────────────────── writing

  /**
   * Queues operations: they show at once and are sent in order. Invalid ops (a bug, or a
   * value the server would refuse) are refused here and never queued.
   */
  dispatch(ops: Op | Op[], opts: { local?: Pending['local']; quiet?: boolean; undo?: Op[]; redo?: Op[]; opId?: string } = {}): Promise<Outcome>[] {
    const list = Array.isArray(ops) ? ops : [ops];
    if (this.readOnly) {
      // The screen offers no way to change a view-only link; a key or a gesture missed is refused here.
      if (!this.state.notices.some((n) => n.key === 'readOnly')) this.notify({ tone: 'info', key: 'readOnly' });
      return list.map(() => Promise.resolve<Outcome>({ opId: newId(), status: 'dropped' }));
    }
    const accepted: Pending[] = [];
    const outcomes = list.map((op) => {
      // A caller that may revise() the op later names it.
      const opId = (list.length === 1 && opts.opId) || newId();
      const parsed = opSchema.safeParse(op);
      if (!parsed.success) {
        console.warn('[noergo] refused op', op.type, parsed.error.issues[0]?.message);
        this.notify({ tone: 'error', key: 'invalid' });
        return Promise.resolve<Outcome>({ opId, status: 'dropped' });
      }
      accepted.push({ opId, op: parsed.data, at: Date.now(), ...(opts.local && list.length === 1 ? { local: opts.local } : {}), ...(opts.quiet ? { quiet: true } : {}) });
      return new Promise<Outcome>((resolve) => this.waiters.set(opId, resolve));
    });
    if (!accepted.length) return outcomes;
    this.pending = [...this.pending, ...accepted];
    if (opts.undo) {
      this.undoStack = [...this.undoStack.slice(-(UNDO_DEPTH - 1)), { undo: opts.undo, redo: opts.redo ?? list }];
      this.redoStack = [];
    }
    this.recompute();
    this.saveQueue();
    void this.flush();
    return outcomes;
  }

  /**
   * Replaces a queued op that has not gone out yet with a newer version of it, under the
   * same opId (the body editor's text, as it is now). False once it has been sent, even
   * with no answer: the server may hold its receipt, and that opId would then answer for
   * the old content and drop the new one. False too for an op that is not valid.
   */
  revise(opId: string, op: Op, local?: Pending['local']): boolean {
    const index = this.pending.findIndex((p) => p.opId === opId);
    if (index < 0 || this.sent.has(opId)) return false;
    const parsed = opSchema.safeParse(op);
    if (!parsed.success) return false;
    // Never sent yet, it counts as queued now: any receipt of it will be younger.
    this.pending = this.pending.map((p, i) => (i === index ? { ...p, op: parsed.data, at: Date.now(), ...(local ? { local } : {}) } : p));
    this.recompute();
    this.saveQueue();
    return true;
  }

  /** Folds or opens ideas on this screen only (a link that only shows). */
  foldHere(ids: readonly string[], collapsed: boolean) {
    if (!ids.length) return;
    for (const id of ids) this.folds.set(id, collapsed);
    this.recompute();
  }

  undo() {
    const step = this.undoStack.at(-1);
    if (!step) return;
    this.undoStack = this.undoStack.slice(0, -1);
    this.redoStack = [...this.redoStack, step];
    this.dispatch(step.undo);
  }

  redo() {
    const step = this.redoStack.at(-1);
    if (!step) return;
    this.redoStack = this.redoStack.slice(0, -1);
    this.undoStack = [...this.undoStack, step];
    this.dispatch(step.redo);
  }

  /** The ops at the head of the queue that fit in one request, and its size in bytes; one at least. */
  private takeBatch(): { batch: Pending[]; bytes: number } {
    const batch: Pending[] = [];
    let bytes = 0;
    for (const p of this.pending) {
      const size = utf8.encode(JSON.stringify(p.op)).length + 64; // and its opId
      if (batch.length && (batch.length >= MAX_BATCH_OPS || bytes + size > this.batchBytes)) break;
      batch.push(p);
      bytes += size;
    }
    return { batch, bytes };
  }

  private async flush(): Promise<void> {
    if (this.sending || !this.running || !this.confirmed || !this.pending.length || this.restored.size) return;
    if (!navigator.onLine) {
      this.emit({ connection: 'offline' });
      return;
    }
    const { batch, bytes } = this.takeBatch();
    for (const p of batch) this.sent.add(p.opId);
    this.sending = true;
    let res: Response;
    try {
      res = await fetch(`${this.api}/ops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: batch.map((p) => ({ opId: p.opId, op: p.op })) }),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      this.sending = false;
      this.retrySend();
      return;
    }
    this.sending = false;
    if (!this.running) return;
    if (res.status === 401) return this.signedOut();
    if (res.status === 429 || res.status >= 500) {
      const after = Number(res.headers.get('Retry-After'));
      this.retrySend(Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
      return;
    }
    if (res.status === 413 && batch.length > 1) {
      // Too large for the server, or for a proxy in front of it: nothing in it was read. The
      // first half goes now and the rest after it, in order. Each op went out, so none is revised.
      this.batchBytes = Math.max(1, Math.floor(bytes / 2));
      void this.flush();
      return;
    }
    if (!res.ok) {
      // The whole batch was refused (an op too large alone, invalid). Retrying would fail the same way.
      this.settle(batch.map((p) => ({ opId: p.opId, status: 'dropped' as const })));
      this.notify({ tone: 'error', key: 'refused' });
      void this.flush();
      return;
    }
    this.sendAttempt = 0;
    const { results } = (await res.json()) as { results: OpOutcome[] };
    this.settle(results);
    void this.flush();
  }

  private retrySend(ms?: number) {
    this.emit({ connection: navigator.onLine ? this.state.connection : 'offline' });
    this.later(() => void this.flush(), ms ?? jitter(Math.min(30_000, 1000 * 2 ** this.sendAttempt++)));
  }

  private settle(results: Outcome[]) {
    const done = new Set<string>();
    const queued = new Map(this.pending.map((p) => [p.opId, p]));
    const orphans: Orphan[] = [];
    const otherwise = new Map<string, string>();
    for (const r of results) {
      done.add(r.opId);
      const p = queued.get(r.opId);
      // A quiet edit with no one waiting came back from the device: no editor is there to merge it.
      const alone = !!p?.quiet && !this.waiters.has(r.opId);
      const lost = r.status === 'conflict' || (r.status === 'rejected' && r.error.code === 'not_found');
      if (r.status === 'applied' && this.confirmed) this.confirmed = applyEffects(this.confirmed, r.effects);
      else if (alone && lost && p && isBodyEdit(p) && p.local.body.trim()) {
        const current = r.status === 'conflict' ? (r.error.details?.current as NoteDto | undefined) : undefined;
        orphans.push({ noteId: p.op.id, body: p.local.body, title: current?.title ?? this.titles.get(p.op.id) });
        otherwise.set(p.op.id, r.status === 'conflict' ? 'conflict' : 'gone');
      } else if (r.status === 'conflict' && (!p?.quiet || alone)) this.notify({ tone: 'error', key: 'conflict' });
      else if (r.status === 'rejected') this.notify({ tone: 'error', key: r.error.code === 'not_found' ? 'gone' : r.error.code === 'limit_reached' ? 'limit' : 'refused' });
      this.waiters.get(r.opId)?.(r);
      this.waiters.delete(r.opId);
      this.sent.delete(r.opId);
    }
    this.pending = this.pending.filter((p) => !done.has(p.opId));
    // After the edits leave the queue: each copy is stored in the same write that drops its edit.
    for (const noteId of this.keepCopies(orphans)) this.notify({ tone: 'error', key: otherwise.get(noteId)! });
    this.recompute();
    this.saveQueue();
    this.saveCacheSoon();
  }

  // ───────────────────────────── what could not be sent

  /**
   * Ops taken from the device are checked once there is a workspace to check them against,
   * before any goes out. One queued longer ago than its receipt lives, less a day, is not
   * sent: the server may have applied it already and kept nothing to say so, and a second
   * time would undo what changed since. A body edit keeps its text in a copy; anything
   * else is dropped, and one notice says how many. A create goes out whatever its age: it
   * carries its own id and the server refuses an id it holds, so a second time changes
   * nothing, and what someone captured offline is never thrown away.
   */
  private checkRestored() {
    if (!this.confirmed || !this.restored.size) return;
    const now = Date.now();
    const shown = withPending(this.confirmed, this.pending);
    const restored = this.pending.filter((p) => this.restored.has(p.opId));
    this.restored.clear();
    for (const p of restored.filter(isBodyEdit)) {
      const title = shown.notes.get(p.op.id)?.title;
      if (title !== undefined) this.titles.set(p.op.id, title);
    }
    const old = restored.filter((p) => !isCreate(p) && now - (p.at ?? now) > SEND_WITHIN_MS);
    if (!old.length) return;
    const gone = new Set(old.map((p) => p.opId));
    this.pending = this.pending.filter((p) => !gone.has(p.opId));
    for (const opId of gone) this.sent.delete(opId);
    const edits = old.filter(isBodyEdit);
    // No merge was tried: the notice says the edit was too old to send.
    const unplaced = this.keepCopies(
      edits.map((p) => ({ noteId: p.op.id, body: p.local.body, title: shown.notes.get(p.op.id)?.title })),
      'offlineTooOldCopy',
    );
    const dropped = old.length - edits.filter((p) => !unplaced.has(p.op.id)).length;
    if (dropped) this.notify({ tone: 'error', key: 'offlineTooOld', values: { count: dropped } });
    this.recompute();
    this.saveQueue();
  }

  /**
   * Keeps text that could not go into its note in a new note: right after it in its
   * thought, or where capture writes when it is gone. One per note, of its newest text (an
   * edit's text holds the earlier ones'), and a notice naming both: `notice` says why
   * (offlineCopy: it could not be merged; offlineTooOldCopy: it was too old to send).
   * Returns the notes it could not keep: an empty text, or a workspace without a thought.
   */
  private keepCopies(orphans: readonly Orphan[], notice: 'offlineCopy' | 'offlineTooOldCopy' = 'offlineCopy'): Set<string> {
    const unplaced = new Set<string>();
    for (const o of new Map(orphans.map((x) => [x.noteId, x])).values()) {
      const data = this.confirmed && withPending(this.confirmed, this.pending);
      const where = data && locate(data, o.noteId);
      const lane = where?.lane ?? (data && captureLane(data, null));
      if (!data || !lane || !o.body.trim()) {
        unplaced.add(o.noteId);
        continue;
      }
      const list = notesByLane(data.notes, [lane.id]).get(lane.id) ?? [];
      const after = where ? list[list.findIndex((n) => n.id === o.noteId) + 1] : list[0];
      const position = where ? between(where.note.position, after?.position ?? null) : between(null, after?.position ?? null);
      const title = (o.title ?? data.notes.get(o.noteId)?.title ?? '').trim() || firstLine(o.body);
      const copy = this.copyTitle(title);
      this.dispatch({ type: 'note.create', id: newId(), laneId: lane.id, title: copy, body: o.body, place: { position } });
      this.notify({ tone: 'error', key: notice, values: { title, copy } });
    }
    return unplaced;
  }

  /** The note's title with the words that say it is a copy, within the limit. */
  private copyTitle(title: string): string {
    const full = this.words.offlineCopy(title);
    const over = full.length - LIMITS.noteTitle;
    return over > 0 ? this.words.offlineCopy(title.slice(0, Math.max(0, title.length - over)).trimEnd()) : full;
  }

  // ───────────────────────────── reading

  /** The whole note with its links; fills in a long body that travelled as an excerpt. */
  async fetchNote(id: string, signal?: AbortSignal): Promise<NoteDetail | null> {
    const res = await fetch(`${this.api}/notes/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', signal });
    if (res.status === 401) {
      this.signedOut();
      return null;
    }
    if (!res.ok) return null;
    const detail = (await res.json()) as NoteDetail;
    if (this.confirmed) {
      this.confirmed = withFullNote(this.confirmed, detail.note);
      this.recompute();
    }
    return detail;
  }

  async search(q: string, signal?: AbortSignal): Promise<SearchHit[]> {
    // The server's search reads the whole workspace; a link has only what the browser holds.
    if (this.shared) return [];
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', cache: 'no-store', signal });
    if (!res.ok) return [];
    return ((await res.json()) as { hits: SearchHit[] }).hits;
  }

  note(id: string): NoteDto | undefined {
    return this.state.data?.notes.get(id);
  }

  // ───────────────────────────── notices

  notify(n: Omit<Notice, 'id'>) {
    const notice = { ...n, id: ++this.noticeSeq };
    this.emit({ notices: [...this.state.notices.slice(-3), notice] });
    this.later(() => this.dismiss(notice.id), n.undo ? 8000 : SLOW_READS.has(n.key) ? 20_000 : 5000);
  }

  dismiss(id: number) {
    if (this.state.notices.some((n) => n.id === id)) this.emit({ notices: this.state.notices.filter((n) => n.id !== id) });
  }

  // ───────────────────────────── cache

  private saveQueue() {
    if (!this.idb) return;
    (this.pending.length ? set(this.queueKey, this.pending, this.idb) : del(this.queueKey, this.idb)).catch(() => {});
  }

  private saveCacheSoon() {
    if (!this.idb || this.cacheTimer) return;
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null;
      if (!this.idb || !this.confirmed || !this.running) return;
      set(`snap:${this.userId}`, { v: CACHE_VERSION, snapshot: toSnapshot(this.confirmed) }, this.idb).catch(() => {});
    }, 1500);
  }
}

/** What a tab that signs out tells the others: whose session ended, nothing else. */
interface SignOutMessage {
  signedOut: string;
}

/** The tabs of this browser, where it has BroadcastChannel; without it, a tab signs out alone, as before. */
function signOutChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel('noergo:sign-out') : null;
  } catch {
    return null;
  }
}

function openCache(): UseStore | null {
  try {
    return typeof indexedDB === 'undefined' ? null : createStore('noergo', 'cache');
  } catch {
    return null;
  }
}

/** Text that could not go into its note, and the note's title when known. */
interface Orphan {
  noteId: string;
  body: string;
  title?: string;
}

/** A body editor's save: a patch, or the whole body when the patch is too long, with the text it leaves the note in. */
const isBodyEdit = (p: Pending): p is Pending & { op: Extract<Op, { type: 'note.update' }>; local: { body: string } } =>
  p.op.type === 'note.update' && (p.op.bodyPatch !== undefined || p.op.body !== undefined) && p.local?.body !== undefined;

/** Something new with an id of its own: sent twice, the second is refused ("id already in use"). */
const isCreate = (p: Pending) => p.op.type.endsWith('.create');

/** A name for text whose note has no title known here: its first line. */
const firstLine = (body: string) => (body.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 80);

/** A key of `user`'s cache: the snapshot, and the queue of each tab (or the one all tabs shared before). */
const ownKey = (key: string, user: string) => key === `snap:${user}` || key === `queue:${user}` || key.startsWith(`queue:${user}:`);

/** Web Locks, where the browser has them (secure contexts only). */
function webLocks(): LockManager | null {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? navigator.locks : null;
}

/** Runs `fn` holding the lock `name` if no one holds it; without Web Locks, always. */
async function whileFree(name: string, fn: () => Promise<void>): Promise<void> {
  const locks = webLocks();
  if (!locks) return fn();
  await locks.request(name, { ifAvailable: true }, async (lock) => {
    if (lock) await fn();
  });
}
