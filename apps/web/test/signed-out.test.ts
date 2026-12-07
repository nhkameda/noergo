import type { Pending } from '@/components/workspace/model';
import { WorkspaceStore, type StoreSource } from '@/components/workspace/store';
import { BodySync } from '@/components/workspace/text-sync';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource, FakeServer, NOTE, fakeBrowser, field, idb, idbOpened, net, until } from './fake-browser';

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

const queued = (user = 'u1') => (idb.get(`queue:${user}`) as Pending[] | undefined) ?? [];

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
    await until(() => !idb.has('queue:u1'), 'the other person’s queue to go');
    expect([...idb.keys()].every((k) => k.endsWith(':u2'))).toBe(true);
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
