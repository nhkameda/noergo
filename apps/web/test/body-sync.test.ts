import { WorkspaceStore } from '@/components/workspace/store';
import { BodySync } from '@/components/workspace/text-sync';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeServer, LANE, NOTE, OTHER, fakeBrowser, field, idb, net, queuedOn, until } from './fake-browser';

vi.mock('idb-keyval', async () => (await import('./fake-browser')).idbKeyval);

const stores: WorkspaceStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
  vi.unstubAllGlobals();
});

/** A page of the app for user u1 over what IndexedDB holds: boots and, online, loads the snapshot. */
async function page(server: FakeServer) {
  const store = new WorkspaceStore('u1', () => {});
  stores.push(store);
  store.start();
  await until(() => store.getState().data !== null, 'the workspace');
  if (navigator.onLine) await until(() => server.snapshot().seq === store.getState().data!.seq, 'the snapshot');
  return store;
}

/** The body editor of a note, open on `store`. */
function open(store: WorkspaceStore, id = NOTE) {
  const note = store.note(id)!;
  const text = field(note.body!);
  return { text, sync: new BodySync(store, id, text, { body: note.body!, version: note.version }) };
}

const queued = () => queuedOn('u1');
const synced = (store: WorkspaceStore) => until(() => store.getState().unsynced === 0, 'the queue to empty');

/** Types `words`, saving after each, as the editor does once typing pauses. */
function type(e: ReturnType<typeof open>, ...words: string[]) {
  for (const w of words) {
    e.text.value += w;
    e.sync.save();
  }
}

describe('body edits while a save is unanswered', () => {
  it('a long time offline with many edits: every one is queued, kept, and sent on reconnect', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    net.setOnline(false);
    for (let i = 1; i <= 40; i++) {
      type(e, ` w${i}`);
      // On the device at once: the queue in IndexedDB and the screen hold the text as typed.
      await until(() => queued().at(-1)?.local?.body === e.text.value, `edit ${i} in IndexedDB`);
      expect(store.note(NOTE)!.body).toBe(e.text.value);
    }
    // Still one edit: the patch that had not left was replaced in place.
    expect(queued()).toHaveLength(1);
    net.setOnline(true);
    await synced(store);
    expect(server.body()).toBe(e.text.value);
    expect(server.received).toHaveLength(1);
  });

  it('the first patch reached the server and its answer was lost: later text follows it, once', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    server.mode = 'lost';
    type(e, ' one');
    await until(() => server.body() === 'Notes one', 'the first patch to land');
    // The connection drops with it.
    server.mode = 'down';
    net.setOnline(false);
    type(e, ' two', ' three', ' four');
    // The first went out and cannot change; the rest is a second patch, kept on the device.
    await until(() => queued().length === 2 && queued()[1]!.local?.body === 'Notes one two three four', 'the second patch');
    server.mode = 'up';
    net.setOnline(true);
    await synced(store);
    // The first is replayed from its receipt, not applied twice.
    expect(server.body()).toBe('Notes one two three four');
    expect(e.text.value).toBe('Notes one two three four');
    expect(e.sync.body).toBe('Notes one two three four');
  });

  it('the first patch never reached the server: it and the later text arrive in order', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    server.mode = 'down'; // navigator still says online: fetch fails and the store retries
    type(e, ' one');
    await until(() => server.received.length === 0 && queued().length === 1, 'the first patch');
    // Each attempt sends what is queued, so each later save after one is a new patch.
    for (const w of [' two', ' three', ' four']) {
      net.setOnline(true); // an attempt
      await new Promise((r) => setTimeout(r, 10));
      type(e, w);
    }
    expect(queued().map((p) => p.local?.body).at(-1)).toBe('Notes one two three four');
    server.mode = 'up';
    net.setOnline(true);
    await synced(store);
    expect(server.body()).toBe('Notes one two three four');
    expect(e.text.value).toBe('Notes one two three four');
  });

  it('an agent wrote meanwhile: both texts are kept, on the server and on screen, nothing twice', async () => {
    const server = new FakeServer({ [NOTE]: 'Intro\n\nMiddle\n\nEnd' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    server.mode = 'lost';
    type(e, '\n\nmine one');
    await until(() => server.received.length === 1, 'the first patch to land');
    server.mode = 'down';
    net.setOnline(false);
    // The agent writes between the first patch and the second.
    server.write(NOTE, `Agent line\n\n${server.body()}`);
    type(e, ' two', ' three');
    server.mode = 'up';
    net.setOnline(true);
    await synced(store);
    expect(server.body()).toBe('Agent line\n\nIntro\n\nMiddle\n\nEnd\n\nmine one two three');
    await until(() => e.text.value === server.body(), 'the agent line on screen');
    expect(e.sync.body).toBe(server.body());
  });

  it('an agent wrote before two patches that land together: its line shows once', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    server.mode = 'down';
    type(e, ' one');
    await new Promise((r) => setTimeout(r, 10));
    type(e, ' two'); // the first went out (and failed): a second patch, which goes out too
    await until(() => queued().length === 2, 'two patches');
    await new Promise((r) => setTimeout(r, 10));
    server.write(NOTE, 'Agent\n\nNotes');
    server.mode = 'up';
    net.setOnline(true);
    await synced(store);
    expect(server.body()).toBe('Agent\n\nNotes one two');
    expect(e.text.value).toBe('Agent\n\nNotes one two');
    // Nothing left to save: the screen and the server agree.
    await new Promise((r) => setTimeout(r, 800));
    expect(server.body()).toBe('Agent\n\nNotes one two');
    expect(store.getState().unsynced).toBe(0);
  });

  it('an agent rewrote a paragraph the person also edited: the conflict merges what it can and saves it', async () => {
    const server = new FakeServer({ [NOTE]: 'alpha beta gamma delta epsilon\n\nsecond paragraph' });
    fakeBrowser(server);
    const store = await page(server);
    const notices = () => store.getState().notices.map((n) => n.key);
    const e = open(store);
    net.setOnline(false);
    e.text.value = 'alpha BETA GAMMA delta epsilon\n\nsecond paragraph';
    e.sync.save();
    type(e, ' and more');
    server.write(NOTE, 'rewritten by the agent\n\nsecond paragraph');
    net.setOnline(true);
    // The patch cannot apply over the rewrite: a conflict, and the editor merges on its side.
    await until(() => notices().includes('conflict'), 'the conflict notice');
    await until(() => server.body() === e.text.value && store.getState().unsynced === 0, 'the merge to be saved');
    // Their paragraph is kept (the notice says so); the person's edit elsewhere reaches the server.
    expect(server.body()).toBe('rewritten by the agent\n\nsecond paragraph and more');
  });

  it('reload while offline: the text is there after the reload and reaches the server online', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const first = await page(server);
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    const e = open(first);
    net.setOnline(false);
    type(e, ' typed', ' on', ' the', ' plane');
    await until(() => queued()[0]?.local?.body === 'Notes typed on the plane', 'the queue');
    first.stop();

    const second = await page(server);
    expect(second.note(NOTE)!.body).toBe('Notes typed on the plane');
    // The editor opens on that text and goes on from it.
    const again = open(second);
    type(again, ' and more');
    net.setOnline(true);
    await synced(second);
    expect(server.body()).toBe('Notes typed on the plane and more');
  });

  it('closing a note and opening another while unsynced: both reach the server', async () => {
    const server = new FakeServer({ [NOTE]: 'First', [OTHER]: 'Second' });
    fakeBrowser(server);
    const store = await page(server);
    server.mode = 'lost';
    const a = open(store, NOTE);
    type(a, ' a1');
    await until(() => server.received.length === 1, 'the first patch to land');
    server.mode = 'down';
    net.setOnline(false);
    a.text.value += ' a2';
    a.sync.save(); // what closing the note does
    const b = open(store, OTHER);
    type(b, ' b1', ' b2');
    server.mode = 'up';
    net.setOnline(true);
    await synced(store);
    expect(server.body(NOTE)).toBe('First a1 a2');
    expect(server.body(OTHER)).toBe('Second b1 b2');
  });

  it('a note created offline takes its body before the server has it', async () => {
    const server = new FakeServer({ [NOTE]: 'First' });
    fakeBrowser(server);
    const store = await page(server);
    net.setOnline(false);
    const id = '00000000-0000-4000-8000-000000000003';
    store.dispatch({ type: 'note.create', id, laneId: LANE, title: 'New', place: { position: 'a5' } });
    const e = open(store, id);
    expect(e.sync.version).toBe(0);
    type(e, 'written', ' offline');
    net.setOnline(true);
    await synced(store);
    expect(server.body(id)).toBe('written offline');
  });
});

describe('a long paste in Chinese', () => {
  // 30,000 characters, a third of what a body holds. In a patch each one takes 9: 270,000.
  const PASTE = '离线写的长段落'.repeat(5000).slice(0, 30_000);
  /** Compares long texts without printing them whole. */
  const same = (a: string | undefined, b: string) => expect(a === b, `${a?.length} characters where ${b.length} were expected`).toBe(true);

  it('is saved: its patch would be longer than the schema takes, so the whole body goes', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    type(e, `\n\n${PASTE}`);
    await synced(store);
    same(server.body(), `Notes\n\n${PASTE}`);
    expect(store.getState().notices).toEqual([]);
    // What is typed after it travels as a patch again.
    type(e, ' end');
    await until(() => store.getState().unsynced === 0 && server.body() === e.text.value, 'the next edit');
    same(e.sync.body, e.text.value);
  });

  it('pasted offline, it waits on the device as the whole body with its text, and goes after a reload', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const first = await page(server);
    await until(() => idb.has('snap:u1'), 'the cached snapshot');
    const e = open(first);
    net.setOnline(false);
    type(e, `\n\n${PASTE}`);
    type(e, ' and more'); // not sent yet: replaced in place, still the whole body
    await until(() => queued()[0]?.local?.body === e.text.value, 'the edit on the device');
    expect(queued()).toHaveLength(1);
    const { op } = queued()[0]!;
    expect(op.type === 'note.update' && [op.baseVersion, op.bodyPatch, op.body === e.text.value]).toEqual([1, undefined, true]);
    first.stop();

    const second = await page(server);
    net.setOnline(true);
    await synced(second);
    same(server.body(), `Notes\n\n${PASTE} and more`);
  });

  it('pasted while an earlier save is unanswered: the note moved on, so it is merged in silence and saved again', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    type(e, ' one'); // goes out at once
    type(e, `\n\n${PASTE}`); // a new op, against version 1: the first one makes it 2
    await until(() => server.body() === e.text.value && store.getState().unsynced === 0, 'the paste on the server');
    same(server.body(), `Notes one\n\n${PASTE}`);
    expect(store.getState().notices).toEqual([]);
    same(e.sync.body, e.text.value);
  });

  it('typed on after it while both are out: the text on screen ends on the server, whole', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    server.mode = 'down'; // each attempt goes out and fails: every save is a new op
    for (const words of [' one', `\n\n${PASTE}`, ' two', ' three']) {
      type(e, words);
      net.setOnline(true); // an attempt
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(queued().length).toBe(4);
    server.mode = 'up';
    net.setOnline(true);
    await until(() => server.body() === e.text.value && store.getState().unsynced === 0, 'the whole text on the server');
    same(server.body(), `Notes one\n\n${PASTE} two three`);
    same(e.text.value, `Notes one\n\n${PASTE} two three`);
  });

  it('an agent wrote meanwhile: its words and the paste both stay', async () => {
    const server = new FakeServer({ [NOTE]: 'Notes' });
    fakeBrowser(server);
    const store = await page(server);
    const e = open(store);
    net.setOnline(false);
    type(e, `\n\n${PASTE}`);
    server.write(NOTE, 'Agent line\n\nNotes');
    net.setOnline(true);
    await until(() => server.body() === `Agent line\n\nNotes\n\n${PASTE}`, 'both texts on the server');
    await until(() => e.text.value === server.body(), 'the agent line on screen');
  });
});

describe('store.revise', () => {
  it('replaces an op that has not gone out, never one that has', async () => {
    const server = new FakeServer({ [NOTE]: 'x' });
    fakeBrowser(server);
    const store = await page(server);
    net.setOnline(false);
    const op = (body: string) => ({ type: 'note.update' as const, id: NOTE, title: body });
    store.dispatch(op('a'), { opId: '00000000-0000-4000-8000-00000000000f' });
    expect(store.revise('00000000-0000-4000-8000-00000000000f', op('b'))).toBe(true);
    await until(() => (queued()[0]?.op as { title?: string } | undefined)?.title === 'b', 'the revised op in IndexedDB');
    server.mode = 'down';
    net.setOnline(true); // goes out, fails
    await new Promise((r) => setTimeout(r, 10));
    expect(store.revise('00000000-0000-4000-8000-00000000000f', op('c'))).toBe(false);
    expect(store.revise('00000000-0000-4000-8000-0000000000ff', op('c'))).toBe(false);
  });
});
