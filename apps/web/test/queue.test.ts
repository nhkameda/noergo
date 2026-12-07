import { mergeQueues, type Pending } from '@/components/workspace/model';
import { WorkspaceStore } from '@/components/workspace/store';
import type { Op } from '@noergo/core/ops/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeServer, LANE, NOTE, fakeBrowser, idb, net, queueKeys, queuedOn, until, type FakeLocks } from './fake-browser';

vi.mock('idb-keyval', async () => (await import('./fake-browser')).idbKeyval);

const stores: WorkspaceStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
  vi.unstubAllGlobals();
});

/** A tab of the app for user u1: boots over what IndexedDB holds, online or from the cache. */
async function tab() {
  const store = new WorkspaceStore('u1', () => {});
  stores.push(store);
  store.start();
  await until(() => store.getState().data !== null, 'the workspace');
  return store;
}

const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const create = (n: number): Op => ({ type: 'note.create', id: id(n), laneId: LANE, title: `Idea ${n}`, place: { position: `a${n}` } });
const stored = (n: number, opId = id(50 + n)): Pending => ({ opId, op: create(n) });
const DAY = 86_400_000;
const tick = () => new Promise((r) => setTimeout(r, 5));
const locks = () => navigator.locks as unknown as FakeLocks;
/** The ids of what the ops stored under `key` create. */
const ids = (key: string) => (idb.get(key) as Pending[]).map((p) => (p.op as { id: string }).id);
const keyHolding = (noteId: string) => queueKeys().find((k) => ids(k).includes(noteId));

/** Two tabs open online (the snapshot cached), then the network goes. */
async function twoTabsOffline() {
  const a = await tab();
  const b = await tab();
  await until(() => idb.has('snap:u1'), 'the cached snapshot');
  net.setOnline(false);
  return { a, b };
}

describe('one stored queue per tab', () => {
  it('two tabs offline keep their changes apart, and a new tab sends both, in the order they were made, once both are closed', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { a, b } = await twoTabsOffline();
    a.dispatch(create(1));
    await tick();
    b.dispatch(create(2));
    await tick();
    a.dispatch(create(3));
    await until(() => queuedOn().length === 3, 'both queues on the device');
    expect(queueKeys()).toHaveLength(2);
    a.stop();
    b.stop();

    net.setOnline(true);
    const c = await tab();
    await until(() => c.getState().unsynced === 0 && server.notes.size === 4, 'every change on the server');
    expect([...server.notes.keys()]).toEqual([NOTE, id(1), id(2), id(3)]);
    await until(() => queueKeys().length === 0, 'the queues to go');
  });

  it('a tab that boots takes a closed tab’s queue and the old shared one, and leaves an open tab’s alone', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { a, b } = await twoTabsOffline();
    a.dispatch(create(1));
    b.dispatch(create(2));
    await until(() => queueKeys().length === 2, 'both queues');
    const keyA = keyHolding(id(1))!;
    b.stop();
    // A tab of the version before, still open somewhere, wrote the key all tabs shared.
    idb.set('queue:u1', [stored(3)]);

    const c = await tab();
    await until(() => c.getState().unsynced === 2, 'the closed tab’s change and the old key’s');
    expect(locks().held.has(keyA)).toBe(true);
    expect(ids(keyA)).toEqual([id(1)]);
    expect(idb.has('queue:u1')).toBe(false);
    await until(() => queueKeys().length === 2, 'b’s key to go');
    expect(ids(queueKeys().find((k) => k !== keyA)!).sort()).toEqual([id(2), id(3)]);

    net.setOnline(true);
    await until(() => a.getState().unsynced === 0 && c.getState().unsynced === 0, 'both tabs to send');
    expect([...server.notes.keys()].sort()).toEqual([NOTE, id(1), id(2), id(3)].sort());
    // Each op went out from one tab only.
    expect(new Set(server.received).size).toBe(server.received.length);
  });

  it('an op found in two stored queues is sent once', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    // A tab took the shared key into its own and was closed before deleting it.
    idb.set('queue:u1', [stored(1)]);
    idb.set('queue:u1:00000000-0000-4000-8000-00000000dead', [stored(1), stored(2)]);
    const c = await tab();
    await until(() => c.getState().unsynced === 0 && server.notes.size === 3, 'the queue to go out');
    expect(server.received).toEqual([id(51), id(52)]);
  });

  it('without Web Locks a tab that boots takes every queue, an open tab’s too, and nothing applies twice', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server, { locks: false });
    const { a } = await twoTabsOffline();
    a.dispatch(create(1));
    await until(() => queuedOn().length === 1, 'the queue');
    const c = await tab();
    await until(() => c.getState().unsynced === 1, 'the open tab’s change, taken');
    net.setOnline(true);
    await until(() => a.getState().unsynced === 0 && c.getState().unsynced === 0, 'both to send');
    // Sent by both tabs; the second answer is the first one's receipt.
    expect(server.received).toHaveLength(2);
    expect(server.received[0]).toBe(server.received[1]);
    expect([...server.notes.keys()]).toEqual([NOTE, id(1)]);
  });

  it('the sign-out button clears every tab’s queue', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { a, b } = await twoTabsOffline();
    a.dispatch(create(1));
    b.dispatch(create(2));
    await until(() => queueKeys().length === 2, 'both queues');
    a.stop();
    await a.clearCache();
    expect(queueKeys()).toEqual([]);
    expect(idb.has('snap:u1')).toBe(false);
  });
});

describe('the age of a queued op', () => {
  it('queues merge by when each op was queued, each in its own order even if the clock went back', () => {
    const op = (opId: string, at?: number): Pending => ({ opId, op: create(1), ...(at === undefined ? {} : { at }) });
    const merged = mergeQueues([op('a', 50), op('b', 30)], [op('c', 40), op('d', 60)], [op('e')]);
    expect(merged.map((p) => p.opId)).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(mergeQueues([op('x', 1), op('y', 2)], [op('x', 1)]).map((p) => p.opId)).toEqual(['x', 'y']);
  });

  it('an op stored without a time (an older version) counts as queued now, and is sent', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    idb.set('snap:u1', { v: 1, snapshot: server.snapshot() });
    idb.set('queue:u1', [stored(1)]);
    net.setOnline(false);
    const before = Date.now();
    const c = await tab();
    await until(() => queuedOn().length === 1 && !idb.has('queue:u1'), 'the queue under the tab’s key');
    const [p] = queuedOn();
    expect(p!.at).toBeGreaterThanOrEqual(before);
    expect(p!.at).toBeLessThanOrEqual(Date.now());
    net.setOnline(true);
    await until(() => c.getState().unsynced === 0, 'the queue to go out');
    expect(server.received).toEqual([id(51)]);
    expect(c.getState().notices).toEqual([]);
  });

  it('an op queued longer ago than its receipt lives, less a day, is not sent: a body edit is kept in a copy, the rest counted in one notice', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    idb.set('snap:u1', { v: 1, snapshot: server.snapshot() });
    const now = Date.now();
    const edit: Pending = {
      opId: id(60),
      op: { type: 'note.update', id: NOTE, baseVersion: 1, bodyPatch: '@@ -1,5 +1,22 @@\n Notes\n+ typed long ago\n' },
      local: { body: 'Notes typed long ago' },
      quiet: true,
      at: now - 31 * DAY,
    };
    idb.set('queue:u1', [{ ...stored(1), at: now - 31 * DAY }, edit, { ...stored(2), at: now - 29.5 * DAY }, { ...stored(3), at: now - 28 * DAY }, { ...stored(4), at: now - 3_600_000 }]);
    // Typed long ago and sent then, or not: the server cannot tell any more, and the note changed since.
    server.write(NOTE, 'Notes, rewritten since');

    const c = await tab();
    await until(() => c.getState().unsynced === 0 && server.notes.size === 4, 'what is young enough, and the copy, on the server');
    // The two ops older than 29 days never went out; the ones younger did.
    expect(server.received.slice(0, 2)).toEqual([id(53), id(54)]);
    expect(server.received).not.toContain(id(51));
    expect(server.received).not.toContain(id(52));
    expect(server.received).not.toContain(id(60));
    expect(server.body(NOTE)).toBe('Notes, rewritten since');
    const copy = [...server.notes.values()].find((n) => n.title === 'First (offline copy)')!;
    expect(copy.body).toBe('Notes typed long ago');
    expect(copy.laneId).toBe(LANE);
    // Right after the note it copies.
    expect(copy.position > server.notes.get(NOTE)!.position && copy.position < 'a3').toBe(true);
    const notices = c.getState().notices.map((n) => [n.key, n.values]);
    expect(notices).toEqual([
      ['offlineCopy', { title: 'First', copy: 'First (offline copy)' }],
      ['offlineTooOld', { count: 2 }],
    ]);
  });
});
