import type { NoteDto } from '@noergo/core/dto';
import { newId } from '@noergo/core/ids';
import type { OpOutcome } from '@noergo/core/ops/execute';
import { opSchema, type Op } from '@noergo/core/ops/schema';
import type { ChangeRow, NoteDetail, SearchHit, Snapshot } from '@noergo/core/read';
import { createStore, del, get, keys, set, type UseStore } from 'idb-keyval';
import { applyEffects, fromSnapshot, toSnapshot, withFolds, withFullNote, withPending, type Data, type Pending } from './model';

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
 * offline. Signing out clears it; a session that ends by itself keeps the pending ops.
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

/** Below the server's 2 MB body limit, with room for JSON escaping. */
const MAX_BATCH_BYTES = 1_500_000;
const MAX_BATCH_OPS = 50;
const UNDO_DEPTH = 100;
const CACHE_VERSION = 1;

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

  constructor(
    private readonly userId: string,
    private readonly onSignedOut: () => void,
    private readonly source: StoreSource = OWN,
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
    if (this.running) return;
    this.running = true;
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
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
  }

  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.running) fn();
    }, ms);
    this.timers.add(t);
  }

  private async boot() {
    this.idb = this.source.cache ? openCache() : null;
    if (this.idb) {
      try {
        // One person's notes must not linger for the next person on this browser.
        for (const k of await keys<string>(this.idb)) if (!String(k).endsWith(`:${this.userId}`)) await del(k, this.idb);
        const [snap, queue] = await Promise.all([get<{ v: number; snapshot: Snapshot }>(`snap:${this.userId}`, this.idb), get<Pending[]>(`queue:${this.userId}`, this.idb)]);
        if (!this.running) return;
        if (snap?.v === CACHE_VERSION && !this.confirmed) this.confirmed = fromSnapshot(snap.snapshot);
        if (Array.isArray(queue) && queue.length) this.pending = [...queue, ...this.pending.filter((p) => !queue.some((q) => q.opId === p.opId))];
        this.recompute();
      } catch {
        this.idb = null; // private browsing, quota: carry on without the cache
      }
    }
    await this.reload();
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
    this.stop();
    void this.keepQueueOnly().finally(this.onSignedOut);
  }

  private async keepQueueOnly() {
    if (!this.source.cache) return;
    const idb = this.idb ?? openCache();
    if (!idb) return;
    try {
      // Written once more and awaited, so the newest queue is stored before the page leaves.
      await Promise.all([del(`snap:${this.userId}`, idb), set(`queue:${this.userId}`, this.pending, idb)]);
    } catch {
      // private browsing, quota
    }
  }

  /** Signing out on this page: nothing of the workspace stays on this device. */
  async clearCache() {
    if (!this.source.cache) return;
    const idb = this.idb ?? openCache();
    if (!idb) return;
    try {
      await Promise.all([del(`snap:${this.userId}`, idb), del(`queue:${this.userId}`, idb)]);
    } catch {
      // nothing cached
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
      accepted.push({ opId, op: parsed.data, ...(opts.local && list.length === 1 ? { local: opts.local } : {}), ...(opts.quiet ? { quiet: true } : {}) });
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
    const at = this.pending.findIndex((p) => p.opId === opId);
    if (at < 0 || this.sent.has(opId)) return false;
    const parsed = opSchema.safeParse(op);
    if (!parsed.success) return false;
    this.pending = this.pending.map((p, i) => (i === at ? { ...p, op: parsed.data, ...(local ? { local } : {}) } : p));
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

  private takeBatch(): Pending[] {
    const batch: Pending[] = [];
    let bytes = 0;
    for (const p of this.pending) {
      const size = JSON.stringify(p.op).length + 64;
      if (batch.length && (batch.length >= MAX_BATCH_OPS || bytes + size > MAX_BATCH_BYTES)) break;
      batch.push(p);
      bytes += size;
    }
    return batch;
  }

  private async flush(): Promise<void> {
    if (this.sending || !this.running || !this.confirmed || !this.pending.length) return;
    if (!navigator.onLine) {
      this.emit({ connection: 'offline' });
      return;
    }
    const batch = this.takeBatch();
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
    if (!res.ok) {
      // The whole batch was refused (too large, invalid). Retrying would fail the same way.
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
    const quiet = new Set(this.pending.filter((p) => p.quiet).map((p) => p.opId));
    for (const r of results) {
      done.add(r.opId);
      if (r.status === 'applied' && this.confirmed) this.confirmed = applyEffects(this.confirmed, r.effects);
      else if (r.status === 'conflict' && !quiet.has(r.opId)) this.notify({ tone: 'error', key: 'conflict' });
      else if (r.status === 'rejected') this.notify({ tone: 'error', key: r.error.code === 'not_found' ? 'gone' : r.error.code === 'limit_reached' ? 'limit' : 'refused' });
      this.waiters.get(r.opId)?.(r);
      this.waiters.delete(r.opId);
      this.sent.delete(r.opId);
    }
    this.pending = this.pending.filter((p) => !done.has(p.opId));
    this.recompute();
    this.saveQueue();
    this.saveCacheSoon();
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
    this.later(() => this.dismiss(notice.id), n.undo ? 8000 : 5000);
  }

  dismiss(id: number) {
    if (this.state.notices.some((n) => n.id === id)) this.emit({ notices: this.state.notices.filter((n) => n.id !== id) });
  }

  // ───────────────────────────── cache

  private saveQueue() {
    if (!this.idb) return;
    set(`queue:${this.userId}`, this.pending, this.idb).catch(() => {});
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

function openCache(): UseStore | null {
  try {
    return typeof indexedDB === 'undefined' ? null : createStore('noergo', 'cache');
  } catch {
    return null;
  }
}
