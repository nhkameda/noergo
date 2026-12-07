import { mergeQueues, type Pending } from '@/components/workspace/model';
import { WorkspaceStore } from '@/components/workspace/store';
import { BodySync } from '@/components/workspace/text-sync';
import type { Op } from '@noergo/core/ops/schema';
import { nBetween } from '@noergo/core/position';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeServer, LANE, NOTE, OTHER, fakeBrowser, field, idb, net, queueKeys, queuedOn, until, type FakeLocks } from './fake-browser';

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
    b.stop(); // a closed tab's queue goes too
    await a.signOutHere();
    expect(queueKeys()).toEqual([]);
    expect(idb.has('snap:u1')).toBe(false);
  });
});

describe('changes not sent yet, before signing out', () => {
  it('are counted across this person’s tabs, open and closed, each op once, and only theirs', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { a, b } = await twoTabsOffline();
    expect(await a.unsentCount()).toBe(0);
    a.dispatch(create(1));
    b.dispatch([create(2), create(3)]);
    await until(() => queuedOn().length === 3, 'both queues on the device');
    // A closed tab's queue, and the old shared key holding one of its ops again.
    idb.set('queue:u1:00000000-0000-4000-8000-00000000dead', [stored(4), stored(5)]);
    idb.set('queue:u1', [stored(4)]);
    idb.set('queue:u2:00000000-0000-4000-8000-00000000beef', [stored(6)]);
    expect(await a.unsentCount()).toBe(5);
    expect(await b.unsentCount()).toBe(5);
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

  it('an op queued longer ago than its receipt lives, less a day, is not sent: a body edit is kept in a copy, a create still goes, the rest is counted in one notice', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes', [OTHER]: 'Next' });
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
    const rename = (n: number, age: number): Pending => ({ opId: id(70 + n), op: { type: 'note.update', id: OTHER, baseVersion: 1, title: `Renamed ${n}` }, at: now - age });
    idb.set('queue:u1', [{ ...stored(1), at: now - 31 * DAY }, edit, rename(1, 31 * DAY), rename(2, 29.5 * DAY), { ...stored(3), at: now - 28 * DAY }, { ...stored(4), at: now - 3_600_000 }]);
    // Typed long ago and sent then, or not: the server cannot tell any more, and the note changed since.
    server.write(NOTE, 'Notes, rewritten since');

    const c = await tab();
    await until(() => c.getState().unsynced === 0 && server.notes.size === 6, 'the creates, and the copy, on the server');
    // The edit and the two renames older than 29 days never went out. The create as old as them did:
    // had it gone before, its id would be refused, and what was captured offline is not thrown away.
    expect(server.received.slice(0, 3)).toEqual([id(51), id(53), id(54)]);
    expect(server.received).not.toContain(id(60));
    expect(server.received).not.toContain(id(71));
    expect(server.received).not.toContain(id(72));
    expect(server.body(NOTE)).toBe('Notes, rewritten since');
    const copy = [...server.notes.values()].find((n) => n.title === 'First (offline copy)')!;
    expect(copy.body).toBe('Notes typed long ago');
    expect(copy.laneId).toBe(LANE);
    // Right after the note it copies.
    expect(copy.position > server.notes.get(NOTE)!.position && copy.position < 'a3').toBe(true);
    const notices = c.getState().notices.map((n) => [n.key, n.values]);
    expect(notices).toEqual([
      // Its own words: nothing was merged, the edit was only too old to send.
      ['offlineTooOldCopy', { title: 'First', copy: 'First (offline copy)' }],
      ['offlineTooOld', { count: 2 }],
    ]);
  });
});

describe('a body edit restored from the device that cannot apply', () => {
  /** Typed offline in the note's editor, then the tab is closed: the edit waits on the device. */
  async function typedOfflineThenClosed(server: FakeServer, noteId: string, edit: (body: string) => string) {
    const first = await tab();
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    net.setOnline(false);
    const note = first.note(noteId)!;
    const text = field(note.body!);
    const sync = new BodySync(first, noteId, text, { body: note.body!, version: note.version });
    text.value = edit(text.value);
    sync.save();
    await until(() => queuedOn()[0]?.local?.body === text.value, 'the edit on the device');
    first.stop();
    return text.value;
  }

  const keys = (store: WorkspaceStore) => store.getState().notices.map((n) => n.key);

  it('a conflict keeps the person’s text in a new note right after the original, and says so', async () => {
    const server = new FakeServer({ [NOTE]: 'alpha beta gamma delta epsilon\n\nsecond paragraph', [OTHER]: 'Next' });
    fakeBrowser(server);
    const typed = await typedOfflineThenClosed(server, NOTE, (b) => b.replace('beta gamma', 'BETA GAMMA'));
    // Meanwhile an agent rewrites the same paragraph.
    server.write(NOTE, 'rewritten by the agent\n\nsecond paragraph');

    net.setOnline(true);
    const again = await tab();
    await until(() => again.getState().unsynced === 0 && server.notes.size === 3, 'the copy on the server');
    expect(server.body(NOTE)).toBe('rewritten by the agent\n\nsecond paragraph');
    const copy = [...server.notes.values()].find((n) => n.id !== NOTE && n.id !== OTHER)!;
    expect(copy.title).toBe('First (offline copy)');
    expect(copy.body).toBe(typed);
    expect(copy.position > server.notes.get(NOTE)!.position && copy.position < server.notes.get(OTHER)!.position).toBe(true);
    expect(again.getState().notices.map((n) => [n.key, n.values])).toEqual([['offlineCopy', { title: 'First', copy: 'First (offline copy)' }]]);
    expect(queuedOn()).toEqual([]);
  });

  it('a note gone to the trash keeps the text where capture writes, under the title this device knew', async () => {
    const server = new FakeServer({ [NOTE]: 'First body', [OTHER]: 'Second body' });
    fakeBrowser(server);
    const typed = await typedOfflineThenClosed(server, OTHER, (b) => `${b} and more`);
    server.notes.delete(OTHER); // in the trash: the server answers not_found

    net.setOnline(true);
    const again = await tab();
    await until(() => again.getState().unsynced === 0 && server.notes.size === 2 && !server.notes.has(OTHER), 'the copy on the server');
    const copy = [...server.notes.values()].find((n) => n.id !== NOTE)!;
    expect(copy.title).toBe('Second (offline copy)');
    expect(copy.body).toBe(typed);
    // At the top of the inbox column, as capture does.
    expect(copy.laneId).toBe(LANE);
    expect(copy.position < server.notes.get(NOTE)!.position).toBe(true);
    expect(keys(again)).toEqual(['offlineCopy']);
  });

  it('a whole body (a paste too long for a patch) that meets a newer version is kept in a copy too', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes', [OTHER]: 'Next' });
    fakeBrowser(server);
    const paste = '离线写的长段落'.repeat(5000);
    const typed = await typedOfflineThenClosed(server, NOTE, (b) => `${b}\n\n${paste}`);
    expect((queuedOn()[0]!.op as { body?: string }).body === typed).toBe(true);
    server.write(NOTE, 'Notes, changed elsewhere');

    net.setOnline(true);
    const again = await tab();
    await until(() => again.getState().unsynced === 0 && server.notes.size === 3, 'the copy on the server');
    expect(server.body(NOTE)).toBe('Notes, changed elsewhere');
    const copy = [...server.notes.values()].find((n) => n.id !== NOTE && n.id !== OTHER)!;
    expect(copy.title).toBe('First (offline copy)');
    expect(copy.body === typed).toBe(true);
    expect(keys(again)).toEqual(['offlineCopy']);
  });

  it('an editor that is open still gets its conflict and merges it itself: no copy', async () => {
    const server = new FakeServer({ [NOTE]: 'alpha beta gamma delta epsilon\n\nsecond paragraph' });
    fakeBrowser(server);
    const store = await tab();
    const note = store.note(NOTE)!;
    const text = field(note.body!);
    const sync = new BodySync(store, NOTE, text, { body: note.body!, version: note.version });
    net.setOnline(false);
    text.value = 'alpha BETA GAMMA delta epsilon\n\nsecond paragraph';
    sync.save();
    text.value += ' and more';
    sync.save();
    server.write(NOTE, 'rewritten by the agent\n\nsecond paragraph');
    net.setOnline(true);
    await until(() => keys(store).includes('conflict'), 'the editor’s own conflict notice');
    await until(() => server.body(NOTE) === text.value && store.getState().unsynced === 0, 'the merge to be saved');
    expect(server.body(NOTE)).toBe('rewritten by the agent\n\nsecond paragraph and more');
    expect(server.notes.size).toBe(1);
    expect(keys(store)).not.toContain('offlineCopy');
  });
});

describe('the size of a request', () => {
  const MB2 = 2 * 1024 * 1024;
  /** `n` new notes in a row, each with `body`. */
  const notes = (n: number, body: string): Op[] => nBetween('a0', null, n).map((position, i) => ({ type: 'note.create', id: id(i + 1), laneId: LANE, title: `Idea ${i + 1}`, body, place: { position } }));
  const sent = (server: FakeServer) => server.requests.filter((r) => r.status === 200).flatMap((r) => r.opIds);

  it('is measured in UTF-8 bytes: 50 notes of 15,000 Chinese characters, 750,000 in length and 2.25 MB on the wire, go in more than one', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const c = await tab();
    const outcomes = await Promise.all(c.dispatch(notes(50, '长'.repeat(15_000))));
    expect(outcomes.every((o) => o.status === 'applied')).toBe(true);
    expect(server.notes.size).toBe(51);
    expect(server.requests.length).toBeGreaterThan(1);
    expect(server.requests.every((r) => r.status === 200 && r.bytes <= MB2)).toBe(true);
    expect(sent(server)).toEqual(outcomes.map((o) => o.opId));
    expect(c.getState().notices).toEqual([]);
  });

  it('a request refused as too large (a proxy that takes less) is split in two, in order, and nothing is lost', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    server.maxBytes = 200_000;
    fakeBrowser(server);
    const c = await tab();
    net.setOnline(false);
    c.dispatch(notes(20, 'x'.repeat(20_000))); // 400 kB, under what the store sends at once
    await until(() => queuedOn().length === 20, 'the queue');
    const order = queuedOn().map((p) => p.opId);
    net.setOnline(true);
    await until(() => c.getState().unsynced === 0, 'every note to go');
    expect(server.notes.size).toBe(21);
    expect(server.requests[0]).toMatchObject({ status: 413, opIds: order });
    expect(server.requests.length).toBeGreaterThan(2);
    // Each op reached the server once, in the order it was queued.
    expect(sent(server)).toEqual(order);
    expect(server.received).toEqual(order);
    expect(c.getState().notices).toEqual([]);
  });

  it('an op too large alone is dropped with the usual notice, and the ops around it go', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    server.maxBytes = 50_000;
    fakeBrowser(server);
    const c = await tab();
    net.setOnline(false);
    const ops = notes(3, 'x'.repeat(10_000));
    ops[1] = { ...ops[1]!, body: 'x'.repeat(60_000) } as Op;
    const outcomes = c.dispatch(ops);
    net.setOnline(true);
    const [first, big, last] = await Promise.all(outcomes);
    expect([first!.status, big!.status, last!.status]).toEqual(['applied', 'dropped', 'applied']);
    expect([...server.notes.keys()]).toEqual([NOTE, id(1), id(3)]);
    expect(c.getState().notices.map((n) => n.key)).toEqual(['refused']);
    expect(queuedOn()).toEqual([]);
  });
});
