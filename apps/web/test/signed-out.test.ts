import { WorkspaceStore, type StoreSource } from '@/components/workspace/store';
import { BodySync } from '@/components/workspace/text-sync';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeBroadcastChannel, FakeEventSource, FakeServer, LANE, NOTE, fakeBrowser, field, idb, idbOpened, net, queueKeys, queuedOn, until } from './fake-browser';

vi.mock('idb-keyval', async () => (await import('./fake-browser')).idbKeyval);

const stores: WorkspaceStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
  vi.unstubAllGlobals();
});

/** A page of the app for `user`; `out` counts its trips to the sign-in page. */
async function page(server: FakeServer, user = 'u1', source?: StoreSource) {
  const out = { count: 0 };
  const store = new WorkspaceStore(user, () => out.count++, source);
  stores.push(store);
  store.start();
  await until(() => store.getState().data !== null, 'the workspace');
  return { store, out };
}

const queued = (user = 'u1') => queuedOn(user);

/** Text typed offline into the note, saved on the device. */
async function typedOffline(store: WorkspaceStore, words: string) {
  net.setOnline(false);
  const note = store.note(NOTE)!;
  const text = field(note.body!);
  const sync = new BodySync(store, NOTE, text, { body: note.body!, version: note.version });
  text.value += words;
  sync.save();
  await until(() => queued()[0]?.local?.body === text.value, 'the queue in IndexedDB');
  return text.value;
}

describe('a session that ends while edits wait', () => {
  it('a 401 keeps the queue of this person on the device; it goes out when they sign in again', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const first = await page(server);
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    const typed = await typedOffline(first.store, ' written before the session ended');
    server.mode = 401;
    net.setOnline(true);
    await until(() => first.out.count === 1, 'the trip to sign in');
    await until(() => !idb.has('snap:u1'), 'the workspace to leave the device');
    expect(queued().map((p) => p.local?.body)).toEqual([typed]);

    server.mode = 'up';
    const again = await page(server);
    await until(() => again.store.getState().unsynced === 0 && server.body() === typed, 'the queue to go out');
  });

  it('a stream that says signed-out keeps it too', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { store, out } = await page(server);
    await until(() => FakeEventSource.last !== null, 'the stream');
    const typed = await typedOffline(store, ' and more');
    FakeEventSource.last!.dispatchEvent(new Event('signed-out'));
    await until(() => out.count === 1, 'the trip to sign in');
    expect(queued().map((p) => p.local?.body)).toEqual([typed]);
  });

  it('someone else signing in on this browser removes it', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const first = await page(server);
    await typedOffline(first.store, ' private words');
    server.mode = 401;
    net.setOnline(true);
    await until(() => first.out.count === 1, 'the trip to sign in');
    server.mode = 'up';
    await page(server, 'u2');
    await until(() => queueKeys('u1').length === 0, 'the other person’s queue to go');
    expect([...idb.keys()].every((k) => k === 'snap:u2' || k.startsWith('queue:u2:'))).toBe(true);
  });

  it('a shared page never opens IndexedDB, a 401 included', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const { store, out } = await page(server, 'visitor', { api: '/api/shared/token', cache: false, readOnly: false });
    server.mode = 401;
    store.dispatch({ type: 'note.update', id: NOTE, title: 'Changed' });
    await until(() => out.count === 1, 'the page to reload');
    expect(idbOpened.count).toBe(0);
    expect(idb.size).toBe(0);
  });
});

describe('signing out in one tab', () => {
  /** u1's keys on the device. */
  const ownKeys = () => [...idb.keys()].filter((k) => k === 'snap:u1' || k.startsWith('queue:u1'));
  const later = () => new Promise((r) => setTimeout(r, 1700)); // past the snapshot's write delay

  it('the person’s other tabs stop, forget their snapshot and queue, go to sign in, and write nothing back', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const a = await page(server);
    const b = await page(server);
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    // Tab b has a change waiting, and an editor open on the note.
    net.setOnline(false);
    b.store.dispatch({ type: 'note.create', id: '00000000-0000-4000-8000-000000000003', laneId: LANE, title: 'Not sent', place: { position: 'a5' } });
    const note = b.store.note(NOTE)!;
    const text = field(note.body!);
    const sync = new BodySync(b.store, NOTE, text, { body: note.body!, version: note.version });
    await until(() => queueKeys().length === 1, 'tab b’s queue');
    net.setOnline(true);

    await a.store.signOutHere();
    expect(FakeBroadcastChannel.posted).toEqual([{ signedOut: 'u1' }]);
    await until(() => b.out.count === 1, 'tab b to go to sign in');
    expect(a.out.count).toBe(0); // the button's own page goes where signOut() sends it
    expect(ownKeys()).toEqual([]);

    // What tab b might still do as it leaves writes nothing: the editor saving as the page
    // hides, a change, an answer that says 401.
    text.value += ' typed as it left';
    sync.save();
    b.store.dispatch({ type: 'note.update', id: NOTE, title: 'Late' });
    server.mode = 401;
    await b.store.fetchNote(NOTE);
    await later();
    expect(ownKeys()).toEqual([]);
    expect(b.out.count).toBe(1);
  });

  it('a tab that meets the 401 before it reads the message does not keep its queue', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const a = await page(server);
    const b = await page(server);
    net.setOnline(false);
    b.store.dispatch({ type: 'note.update', id: NOTE, title: 'Not sent' });
    await until(() => queueKeys().length === 1, 'tab b’s queue');
    await a.store.signOutHere(); // b reads the message on a later task
    // The cookie is gone: b's send answers 401 first, and b stores its queue as for any session that ended.
    server.mode = 401;
    net.setOnline(true);
    await until(() => b.out.count === 1, 'tab b to go to sign in');
    await later();
    expect(ownKeys()).toEqual([]);
  });

  it('a shared page neither tells nor listens', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const own = await page(server);
    const link = await page(server, 'u1', { api: '/api/shared/token', cache: false, readOnly: false });
    expect(FakeBroadcastChannel.open.size).toBe(1);
    await link.store.signOutHere();
    expect(FakeBroadcastChannel.posted).toEqual([]);
    await own.store.signOutHere();
    await later();
    expect(link.out.count).toBe(0);
    expect(link.store.getState().connection).not.toBe('offline');
  });

  it('without BroadcastChannel the tab signs out alone, as before', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server, { broadcast: false });
    const a = await page(server);
    const b = await page(server);
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    await a.store.signOutHere();
    expect(ownKeys()).toEqual([]);
    expect(b.out.count).toBe(0);
  });
});
