import { afterAll, describe, expect, it } from 'vitest';
import { ensureActor } from '../src/actors';
import { recordConnection } from '../src/agents';
import { sql, withWorkspace } from '../src/db';
import { storeImage } from '../src/files';
import { newId } from '../src/ids';
import { LIMITS } from '../src/limits';
import { executeOps, type ExecCtx, type OpOutcome } from '../src/ops/execute';
import type { Op } from '../src/ops/schema';
import { snapshot } from '../src/read';
import { createShare } from '../src/shares';
import { listTrash, purgeTrash, TRASH_LIST_LIMIT, type TrashPurged } from '../src/trash';
import { closePools, newAccount, pools, testDb } from './fixtures';

/** Every op must apply. */
async function ok(ctx: ExecCtx, ...ops: Op[]): Promise<void> {
  const outcomes = await executeOps(ctx, ops.map((op) => ({ opId: newId(), op })), pools().app);
  for (const o of outcomes) if (o.status !== 'applied') throw new Error(`expected applied, got ${JSON.stringify(o)}`);
}

async function attempt(ctx: ExecCtx, op: Op): Promise<OpOutcome | undefined> {
  return (await executeOps(ctx, [{ opId: newId(), op }], pools().app))[0];
}

/** Puts a row's deleted_at `days` in the past, as if it had gone to the trash then. */
const age = (table: 'notes' | 'lanes' | 'boards' | 'links', id: string, days: number) =>
  sql`UPDATE ${sql.table(table)} SET deleted_at = now() - make_interval(days => ${days}) WHERE id = ${id}`.execute(pools().jobs);

/** The ids of a table's rows in one workspace, read past row-level security. */
const idsIn = async (table: 'notes' | 'lanes' | 'boards' | 'links' | 'attachments' | 'shares', ws: string) =>
  (await sql<{ id: string }>`SELECT id FROM ${sql.table(table)} WHERE workspace_id = ${ws}`.execute(pools().jobs)).rows.map((r) => r.id);

const counters = async (ws: string) => {
  const row = await pools().jobs.selectFrom('workspaces').select(['note_count', 'storage_bytes']).where('id', '=', ws).executeTakeFirstOrThrow();
  return { notes: Number(row.note_count), bytes: Number(row.storage_bytes) };
};

/** The rows that still name `id` from a table without a foreign key to it, plus revisions and pending wikilinks. */
async function traces(id: string) {
  const { rows } = await sql<{ links: number; layouts: number; revisions: number; pending: number; shares: number }>`SELECT
    (SELECT count(*)::int FROM links WHERE from_id = ${id} OR to_id = ${id}) AS links,
    (SELECT count(*)::int FROM node_layouts WHERE node_id = ${id} OR view_id = ${id}) AS layouts,
    (SELECT count(*)::int FROM note_revisions WHERE note_id = ${id}) AS revisions,
    (SELECT count(*)::int FROM unresolved_wikilinks WHERE note_id = ${id}) AS pending,
    (SELECT count(*)::int FROM shares WHERE target_id = ${id}) AS shares`.execute(pools().jobs);
  return rows[0]!;
}
const NO_TRACE = { links: 0, layouts: 0, revisions: 0, pending: 0, shares: 0 };

/** Everything a workspace holds, counted table by table, with its counters. */
async function holdings(ws: string) {
  const { rows } = await sql<Record<string, number>>`SELECT
    (SELECT count(*)::int FROM notes WHERE workspace_id = ${ws}) AS notes,
    (SELECT count(*)::int FROM notes WHERE workspace_id = ${ws} AND deleted_at IS NOT NULL) AS trashed_notes,
    (SELECT count(*)::int FROM lanes WHERE workspace_id = ${ws}) AS lanes,
    (SELECT count(*)::int FROM boards WHERE workspace_id = ${ws}) AS boards,
    (SELECT count(*)::int FROM links WHERE workspace_id = ${ws}) AS links,
    (SELECT count(*)::int FROM node_layouts WHERE workspace_id = ${ws}) AS layouts,
    (SELECT count(*)::int FROM note_revisions WHERE workspace_id = ${ws}) AS revisions,
    (SELECT count(*)::int FROM unresolved_wikilinks WHERE workspace_id = ${ws}) AS pending,
    (SELECT count(*)::int FROM attachments WHERE workspace_id = ${ws}) AS attachments,
    (SELECT count(*)::int FROM shares WHERE workspace_id = ${ws}) AS shares,
    (SELECT note_count FROM workspaces WHERE id = ${ws}) AS note_count,
    (SELECT storage_bytes FROM workspaces WHERE id = ${ws}) AS storage_bytes`.execute(pools().jobs);
  return rows[0]!;
}

const rowsRemoved = (p: TrashPurged) => p.notes + p.lanes + p.boards + p.links + p.layouts + p.shares + p.attachments;

/** A stored picture of `size` bytes, distinct for each size. */
const picture = (ctx: ExecCtx, size: number) =>
  storeImage(ctx, { bytes: new Uint8Array(size).fill(size % 251), mime: 'image/webp', width: 40, height: 30 }, pools().app);

describe.skipIf(!testDb)('trash purge', () => {
  afterAll(closePools);

  it('removes a note trashed more than 30 days ago, with its revisions, links, places and pending wikilinks', async () => {
    const a = await newAccount();
    const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const [old, young, live] = [newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'note.create', id: live, laneId: lane.id, title: 'Live one' },
      { type: 'note.create', id: old, laneId: lane.id, title: 'Old one', body: 'See [[Live one]] and [[Nowhere yet]].' },
      { type: 'note.create', id: young, laneId: lane.id, title: 'Young one' },
      { type: 'link.create', id: newId(), from: { kind: 'lane', id: lane.id }, to: { kind: 'note', id: old } },
      { type: 'link.create', id: newId(), from: { kind: 'note', id: live }, to: { kind: 'note', id: young } },
      { type: 'layout.set', viewKind: 'lane_map', viewId: lane.id, nodes: [{ kind: 'note', id: old, x: 1, y: 2 }, { kind: 'note', id: live, x: 3, y: 4 }] },
    );
    // An agent's write cuts a revision first.
    await ok({ ...a.ctx, actorKind: 'agent' }, { type: 'note.update', id: old, tagsAdd: ['x'] });
    await ok(a.ctx, { type: 'note.delete', id: old }, { type: 'note.delete', id: young });
    await age('notes', old, 31);
    await age('notes', young, 29);
    expect(await traces(old)).toEqual({ links: 2, layouts: 1, revisions: 1, pending: 1, shares: 0 });
    const before = await counters(a.workspaceId);

    const purged = await purgeTrash(pools().jobs);

    expect(purged).toMatchObject({ notes: 1, lanes: 0, boards: 0, links: 2, layouts: 1, attachments: 0, bytes: 0 });
    const notes = await idsIn('notes', a.workspaceId);
    expect(notes).not.toContain(old);
    expect(notes).toEqual(expect.arrayContaining([young, live]));
    expect(await traces(old)).toEqual(NO_TRACE);
    // What hangs from the live note and the one still in the trash stays.
    expect(await traces(young)).toMatchObject({ links: 1 });
    expect(await traces(live)).toMatchObject({ links: 1, layouts: 1 });
    expect(await counters(a.workspaceId)).toEqual({ notes: before.notes - 1, bytes: before.bytes });
    await ok(a.ctx, { type: 'note.restore', id: young });
    expect(await attempt(a.ctx, { type: 'note.restore', id: old })).toMatchObject({ status: 'rejected', error: { code: 'not_found' } });
  });

  it('removes a lane trashed more than 30 days ago with its notes, and keeps a restorable one whole', async () => {
    const a = await newAccount();
    const board = (await snapshot(a.workspaceId, pools().app)).boards[0]!;
    const [gone, kept, goneA, goneB, keptNote] = [newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'lane.create', id: gone, boardId: board.id, title: 'Gone' },
      { type: 'lane.create', id: kept, boardId: board.id, title: 'Kept' },
      { type: 'note.create', id: goneA, laneId: gone, title: 'a' },
      { type: 'note.create', id: goneB, laneId: gone, title: 'b' },
      { type: 'note.create', id: keptNote, laneId: kept, title: 'c' },
      { type: 'layout.set', viewKind: 'lane_map', viewId: gone, nodes: [{ kind: 'note', id: goneA, x: 0, y: 0 }] },
      { type: 'layout.set', viewKind: 'board_map', viewId: board.id, nodes: [{ kind: 'lane', id: gone, x: 0, y: 0 }, { kind: 'lane', id: kept, x: 9, y: 9 }] },
      { type: 'link.create', id: newId(), from: { kind: 'lane', id: kept }, to: { kind: 'lane', id: gone } },
    );
    await createShare(a, { kind: 'lane', id: gone }, 'view', pools().app);
    await createShare(a, { kind: 'lane', id: kept }, 'edit', pools().app);
    // b went to the trash on its own after its lane: it still goes with the lane.
    await ok(a.ctx, { type: 'lane.delete', id: gone }, { type: 'note.delete', id: goneB }, { type: 'lane.delete', id: kept });
    await age('lanes', gone, 31);
    await age('notes', goneB, 5);
    await age('lanes', kept, 10);
    const before = await counters(a.workspaceId);

    const purged = await purgeTrash(pools().jobs);

    expect(purged).toMatchObject({ notes: 2, lanes: 1, boards: 0, shares: 1 });
    expect(await idsIn('lanes', a.workspaceId)).not.toContain(gone);
    const notes = await idsIn('notes', a.workspaceId);
    expect(notes).not.toContain(goneA);
    expect(notes).not.toContain(goneB);
    for (const id of [gone, goneA, goneB]) expect(await traces(id)).toEqual(NO_TRACE);
    expect(await counters(a.workspaceId)).toEqual({ notes: before.notes - 2, bytes: before.bytes });

    // The lane inside the window comes back with its note, its place and its share.
    expect(await traces(kept)).toMatchObject({ layouts: 1, shares: 1 });
    await ok(a.ctx, { type: 'lane.restore', id: kept });
    const s = await snapshot(a.workspaceId, pools().app);
    expect(s.lanes.map((l) => l.id)).toContain(kept);
    expect(s.notes.map((n) => n.id)).toContain(keptNote);
  });

  it('removes a board trashed more than 30 days ago with its lanes and notes', async () => {
    const a = await newAccount();
    const [gone, young, l1, l2, l3, n1, n2, n3, n4] = [newId(), newId(), newId(), newId(), newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'board.create', id: gone, title: 'Gone' },
      { type: 'board.create', id: young, title: 'Young' },
      { type: 'lane.create', id: l1, boardId: gone, title: 'one' },
      { type: 'lane.create', id: l2, boardId: gone, title: 'two' },
      { type: 'lane.create', id: l3, boardId: young, title: 'three' },
      { type: 'note.create', id: n1, laneId: l1, title: 'n1' },
      { type: 'note.create', id: n2, laneId: l1, title: 'n2' },
      { type: 'note.create', id: n3, laneId: l2, title: 'n3' },
      { type: 'note.create', id: n4, laneId: l3, title: 'n4' },
      { type: 'layout.set', viewKind: 'board_map', viewId: gone, nodes: [{ kind: 'lane', id: l1, x: 0, y: 0 }, { kind: 'note', id: n1, x: 1, y: 1 }] },
      { type: 'layout.set', viewKind: 'graph', viewId: a.workspaceId, nodes: [{ kind: 'board', id: gone, x: 0, y: 0 }, { kind: 'board', id: young, x: 5, y: 5 }] },
      { type: 'link.create', id: newId(), from: { kind: 'board', id: young }, to: { kind: 'board', id: gone } },
    );
    await createShare(a, { kind: 'board', id: gone }, 'view', pools().app);
    // A lane of it went to the trash on its own later: it goes with the board.
    await ok(a.ctx, { type: 'board.delete', id: gone }, { type: 'lane.delete', id: l2 }, { type: 'board.delete', id: young });
    await age('boards', gone, 31);
    await age('lanes', l2, 5);
    await age('boards', young, 29);
    const before = await counters(a.workspaceId);

    const purged = await purgeTrash(pools().jobs);

    expect(purged).toMatchObject({ notes: 3, lanes: 2, boards: 1, shares: 1 });
    expect(await idsIn('boards', a.workspaceId)).not.toContain(gone);
    const lanes = await idsIn('lanes', a.workspaceId);
    for (const id of [l1, l2]) expect(lanes).not.toContain(id);
    const notes = await idsIn('notes', a.workspaceId);
    for (const id of [n1, n2, n3]) expect(notes).not.toContain(id);
    for (const id of [gone, l1, l2, n1, n2, n3]) expect(await traces(id)).toEqual(NO_TRACE);
    expect(await counters(a.workspaceId)).toEqual({ notes: before.notes - 3, bytes: before.bytes });

    expect(await traces(young)).toMatchObject({ layouts: 1 });
    expect(lanes).toContain(l3);
    expect(notes).toContain(n4);
    await ok(a.ctx, { type: 'board.restore', id: young });
  });

  it('frees a picture only purged notes and lanes used, gives its bytes back, and keeps one still in use', async () => {
    const a = await newAccount();
    const [lane, other] = (await snapshot(a.workspaceId, pools().app)).lanes;
    const [f1, f2, f3, f4, f5] = [await picture(a.ctx, 100), await picture(a.ctx, 200), await picture(a.ctx, 300), await picture(a.ctx, 400), await picture(a.ctx, 500)];
    const frame = (fileId: string) => ({ fileId, x: 0.5, y: 0.5, z: 1, w: 40, h: 30, bg: '#ffffff' });
    const [p1, p2, p2b, p3, p5, p5b, coverLane] = [newId(), newId(), newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      // f1: only a note that goes.
      { type: 'note.create', id: p1, laneId: lane!.id, title: '', attachmentId: f1.id },
      // f2: a note that goes and a live one.
      { type: 'note.create', id: p2, laneId: lane!.id, title: '', attachmentId: f2.id },
      { type: 'note.create', id: p2b, laneId: lane!.id, title: '', attachmentId: f2.id },
      // f3: a note that goes and the cover of a live lane.
      { type: 'note.create', id: p3, laneId: lane!.id, title: '', attachmentId: f3.id },
      { type: 'lane.update', id: other!.id, cover: frame(f3.id) },
      // f4: only the cover of a lane that goes.
      { type: 'lane.create', id: coverLane, boardId: other!.boardId, title: 'covered' },
      { type: 'lane.update', id: coverLane, cover: frame(f4.id) },
      // f5: a note that goes and one still in the trash, restorable.
      { type: 'note.create', id: p5, laneId: lane!.id, title: '', attachmentId: f5.id },
      { type: 'note.create', id: p5b, laneId: lane!.id, title: '', attachmentId: f5.id },
    );
    await ok(a.ctx, ...[p1, p2, p3, p5, p5b].map((id): Op => ({ type: 'note.delete', id })), { type: 'lane.delete', id: coverLane });
    for (const id of [p1, p2, p3, p5]) await age('notes', id, 31);
    await age('notes', p5b, 10);
    await age('lanes', coverLane, 31);
    const before = await counters(a.workspaceId);
    expect(before.bytes).toBe(1500);

    const purged = await purgeTrash(pools().jobs);

    expect(purged).toMatchObject({ notes: 4, lanes: 1, attachments: 2, bytes: 500 });
    const files = await idsIn('attachments', a.workspaceId);
    expect(files).not.toContain(f1.id);
    expect(files).not.toContain(f4.id);
    expect(files).toEqual(expect.arrayContaining([f2.id, f3.id, f5.id]));
    expect(await counters(a.workspaceId)).toEqual({ notes: before.notes - 4, bytes: 1000 });
    await ok(a.ctx, { type: 'note.restore', id: p5b });
  });

  it('removes links deleted on their own once they are past the window', async () => {
    const a = await newAccount();
    const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const [p, q, oldLink, youngLink] = [newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'note.create', id: p, laneId: lane.id, title: 'p' },
      { type: 'note.create', id: q, laneId: lane.id, title: 'q' },
      { type: 'link.create', id: oldLink, from: { kind: 'note', id: p }, to: { kind: 'note', id: q } },
      { type: 'link.create', id: youngLink, from: { kind: 'lane', id: lane.id }, to: { kind: 'note', id: p } },
      { type: 'link.delete', id: oldLink },
      { type: 'link.delete', id: youngLink },
    );
    await age('links', oldLink, 31);
    await age('links', youngLink, 5);
    const before = await counters(a.workspaceId);

    const purged = await purgeTrash(pools().jobs);

    expect(purged).toMatchObject({ notes: 0, links: 1 });
    const links = await idsIn('links', a.workspaceId);
    expect(links).not.toContain(oldLink);
    expect(links).toContain(youngLink);
    expect(await idsIn('notes', a.workspaceId)).toEqual(expect.arrayContaining([p, q]));
    expect(await counters(a.workspaceId)).toEqual(before);
  });

  it('leaves every other workspace as it was', async () => {
    const a = await newAccount();
    const b = await newAccount();
    const { jobs } = pools();
    const laneA = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const sb = await snapshot(b.workspaceId, pools().app);
    const laneB = sb.lanes[0]!;
    const fileA = await picture(a.ctx, 600);
    const fileB = await picture(b.ctx, 600);
    const [gone, liveB, trashedB, linkB] = [newId(), newId(), newId(), newId()];
    await ok(a.ctx, { type: 'note.create', id: gone, laneId: laneA.id, title: 'Shared title', attachmentId: fileA.id }, { type: 'note.delete', id: gone });
    await age('notes', gone, 31);
    // b holds the same kinds of things, all still inside the window or live.
    await ok(
      b.ctx,
      { type: 'note.create', id: liveB, laneId: laneB.id, title: 'Shared title', body: '[[Missing]]' },
      { type: 'note.create', id: trashedB, laneId: laneB.id, title: 'b trashed', attachmentId: fileB.id },
      { type: 'link.create', id: linkB, from: { kind: 'note', id: liveB }, to: { kind: 'note', id: trashedB } },
      { type: 'note.delete', id: trashedB },
      { type: 'link.delete', id: linkB },
      { type: 'lane.delete', id: sb.lanes[1]!.id },
    );
    await ok({ ...b.ctx, actorKind: 'agent' }, { type: 'note.update', id: liveB, tagsAdd: ['y'] });
    await age('notes', trashedB, 29);
    await age('links', linkB, 29);
    await age('lanes', sb.lanes[1]!.id, 29);
    // Links and layouts have no foreign key: only the workspace filter keeps a statement out
    // of b, so rows of b naming a's purged note must stay.
    await sql`INSERT INTO links (workspace_id, from_kind, from_id, to_kind, to_id) VALUES (${b.workspaceId}, 'note', ${liveB}, 'note', ${gone})`.execute(jobs);
    await sql`INSERT INTO node_layouts (workspace_id, view_kind, view_id, node_kind, node_id, x, y) VALUES (${b.workspaceId}, 'graph', ${b.workspaceId}, 'note', ${gone}, 0, 0)`.execute(jobs);
    const beforeB = await holdings(b.workspaceId);
    const beforeA = await counters(a.workspaceId);

    const purged = await purgeTrash(jobs);

    expect(purged).toMatchObject({ notes: 1, attachments: 1, bytes: 600 });
    expect(await holdings(b.workspaceId)).toEqual(beforeB);
    expect(await traces(gone)).toMatchObject({ links: 1, layouts: 1 });
    expect(await idsIn('attachments', b.workspaceId)).toContain(fileB.id);
    expect(await counters(a.workspaceId)).toEqual({ notes: beforeA.notes - 1, bytes: beforeA.bytes - 600 });
  });

  it('works in batches, survives a counter that drifted, and a second run removes nothing', async () => {
    const a = await newAccount();
    const board = (await snapshot(a.workspaceId, pools().app)).boards[0]!;
    const lane = newId();
    const notes = Array.from({ length: 5 }, () => newId());
    const file = await picture(a.ctx, 700);
    await ok(
      a.ctx,
      { type: 'lane.create', id: lane, boardId: board.id, title: 'many' },
      ...notes.map((id, i): Op => ({ type: 'note.create', id, laneId: lane, title: `n${i}`, ...(i === 0 ? { attachmentId: file.id } : {}) })),
      { type: 'lane.delete', id: lane },
    );
    await age('lanes', lane, 31);
    // Counters below what the purge takes off: they stop at zero instead of breaking the CHECK.
    await pools().jobs.updateTable('workspaces').set({ note_count: 2, storage_bytes: 100 }).where('id', '=', a.workspaceId).execute();

    const purged = await purgeTrash(pools().jobs, 2);

    expect(purged).toMatchObject({ notes: 5, lanes: 1, attachments: 1, bytes: 700 });
    expect(await counters(a.workspaceId)).toEqual({ notes: 0, bytes: 0 });
    expect(await idsIn('lanes', a.workspaceId)).not.toContain(lane);
    expect(rowsRemoved(await purgeTrash(pools().jobs))).toBe(0);
    expect(rowsRemoved(await purgeTrash(pools().jobs, 2))).toBe(0);
  });
});

/** The context of an agent connected to `a`'s account, writing as itself. */
async function agentOf(a: { userId: string; workspaceId: string }, name: string): Promise<ExecCtx> {
  const { app } = pools();
  const { connectionId } = await recordConnection({ userId: a.userId, clientId: `dcr_${newId()}`, grantId: `grant-${newId()}`, clientName: name, redirectHost: 'agent.example.com', scopes: ['notes:read', 'notes:write'], readOnly: false }, app);
  const actorId = await withWorkspace(a.workspaceId, (tx) => ensureActor(tx, a.workspaceId, { kind: 'agent', connectionId, label: name }), { db: app });
  return { workspaceId: a.workspaceId, actorId, actorKind: 'agent' };
}

const DAY = 86_400_000;

describe.skipIf(!testDb)('trash listing', () => {
  afterAll(closePools);

  it('lists what was trashed, newest first, with where it lived, who sent it and when it goes', async () => {
    const a = await newAccount();
    const s = await snapshot(a.workspaceId, pools().app);
    const board = s.boards[0]!;
    const lane = s.lanes.find((l) => l.boardId === board.id)!;
    const [idea, untitled, thought, inThought, other] = [newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'note.create', id: idea, laneId: lane.id, title: 'Buy milk' },
      { type: 'note.create', id: untitled, laneId: lane.id, title: '', body: 'Only a body   with\nspaces' },
      { type: 'lane.create', id: thought, boardId: board.id, title: 'Plans' },
      { type: 'note.create', id: inThought, laneId: thought, title: 'Inside' },
      { type: 'board.create', id: other, title: 'Old board' },
      { type: 'lane.create', id: newId(), boardId: other, title: 'On it' },
    );
    const agent = await agentOf(a, 'Grok');
    await ok(agent, { type: 'note.delete', id: idea });
    await ok(a.ctx, { type: 'note.delete', id: untitled }, { type: 'lane.delete', id: thought }, { type: 'board.delete', id: other });
    await age('notes', idea, 3);
    await age('notes', untitled, 2);
    await age('lanes', thought, 1);

    const { items, more } = await listTrash(a.workspaceId, { viewerId: a.userId }, pools().app);

    expect(more).toBe(false);
    expect(items.map((i) => i.id)).toEqual([other, thought, untitled, idea]);
    const [b, l, u, n] = items;
    expect(b).toMatchObject({ kind: 'board', title: 'Old board', board: null, lane: null, blockedBy: null, contains: 1, by: { kind: 'user', label: 'Test', self: true } });
    expect(l).toMatchObject({ kind: 'lane', title: 'Plans', board: { id: board.id, title: board.title }, lane: null, blockedBy: null, contains: 1 });
    expect(u).toMatchObject({ kind: 'note', title: '', excerpt: 'Only a body with spaces', lane: { id: lane.id, title: lane.title } });
    expect(n).toMatchObject({ kind: 'note', title: 'Buy milk', board: { id: board.id, title: board.title }, lane: { id: lane.id, title: lane.title }, blockedBy: null, by: { kind: 'agent', label: 'Grok', self: false } });
    expect(n!.excerpt).toBeUndefined();
    // The worker's window, from the same constant.
    expect(Date.parse(n!.purgeAt) - Date.parse(n!.deletedAt)).toBe(LIMITS.trashDays * DAY);
    // The idea of a trashed thought comes back with it and is not listed on its own.
    expect(items.map((i) => i.id)).not.toContain(inThought);
    // Someone else reading it sees the name, not "you".
    expect((await listTrash(a.workspaceId, {}, pools().app)).items[0]!.by).toMatchObject({ self: false });
  });

  it('never shows nor restores the trash of another workspace', async () => {
    const a = await newAccount();
    const b = await newAccount();
    const laneA = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const [secret, mine] = [newId(), newId()];
    await ok(a.ctx, { type: 'note.create', id: secret, laneId: laneA.id, title: 'Secret of a' }, { type: 'note.delete', id: secret }, { type: 'lane.delete', id: laneA.id });
    await age('notes', secret, 1);
    const laneB = (await snapshot(b.workspaceId, pools().app)).lanes[0]!;
    await ok(b.ctx, { type: 'note.create', id: mine, laneId: laneB.id, title: 'Mine' }, { type: 'note.delete', id: mine });

    const seen = await listTrash(b.workspaceId, { viewerId: a.userId }, pools().app);
    expect(seen.items.map((i) => i.id)).toEqual([mine]);
    expect(JSON.stringify(seen)).not.toContain('Secret of a');
    // Its ids answer not_found from the other workspace, as if they did not exist.
    for (const op of [{ type: 'note.restore', id: secret }, { type: 'lane.restore', id: laneA.id }] as Op[]) {
      expect(await attempt(b.ctx, op)).toMatchObject({ status: 'rejected', error: { code: 'not_found' } });
    }
    expect((await listTrash(a.workspaceId, {}, pools().app)).items.map((i) => i.id)).toEqual([laneA.id, secret]);
  });

  it('leaves out what is past the window, by its own date or its container’s, and what was purged', async () => {
    const a = await newAccount();
    const s = await snapshot(a.workspaceId, pools().app);
    const live = s.lanes[0]!;
    const [old, young, lane, inOldLane, gone] = [newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'note.create', id: old, laneId: live.id, title: 'old' },
      { type: 'note.create', id: young, laneId: live.id, title: 'young' },
      { type: 'note.create', id: gone, laneId: live.id, title: 'gone' },
      { type: 'lane.create', id: lane, boardId: s.boards[0]!.id, title: 'old lane' },
      { type: 'note.create', id: inOldLane, laneId: lane, title: 'in old lane' },
      { type: 'note.delete', id: inOldLane },
      { type: 'lane.delete', id: lane },
      { type: 'note.delete', id: old },
      { type: 'note.delete', id: young },
      { type: 'note.delete', id: gone },
    );
    await age('notes', old, 31);
    await age('notes', young, 29);
    await age('notes', inOldLane, 2);
    await age('lanes', lane, 31);
    // Not purged yet, and already left out.
    expect((await listTrash(a.workspaceId, {}, pools().app)).items.map((i) => i.id)).toEqual([gone, young]);

    await age('notes', gone, 40);
    await purgeTrash(pools().jobs);
    const after = await listTrash(a.workspaceId, {}, pools().app);
    expect(after.items.map((i) => i.id)).toEqual([young]);
    expect(Date.parse(after.items[0]!.purgeAt) - Date.parse(after.items[0]!.deletedAt)).toBe(LIMITS.trashDays * DAY);
  });

  it('says when a thought or board around it is in the trash too, and goes when its container does', async () => {
    const a = await newAccount();
    const board = (await snapshot(a.workspaceId, pools().app)).boards[0]!;
    const [other, lane, onOther, idea, ideaOnOther] = [newId(), newId(), newId(), newId(), newId()];
    await ok(
      a.ctx,
      { type: 'lane.create', id: lane, boardId: board.id, title: 'Thought' },
      { type: 'note.create', id: idea, laneId: lane, title: 'Idea' },
      { type: 'board.create', id: other, title: 'Other' },
      { type: 'lane.create', id: onOther, boardId: other, title: 'On other' },
      { type: 'note.create', id: ideaOnOther, laneId: onOther, title: 'Idea on other' },
      // Leaves first, then their containers.
      { type: 'note.delete', id: idea },
      { type: 'lane.delete', id: lane },
      { type: 'note.delete', id: ideaOnOther },
      { type: 'lane.delete', id: onOther },
      { type: 'board.delete', id: other },
    );
    await age('notes', idea, 3);
    await age('lanes', lane, 5);
    await age('boards', other, 1);
    const byId = async () => new Map((await listTrash(a.workspaceId, {}, pools().app)).items.map((i) => [i.id, i]));

    let items = await byId();
    expect(items.get(idea)).toMatchObject({ blockedBy: 'lane' });
    expect(items.get(idea)!.contains).toBeUndefined();
    expect(items.get(lane)).toMatchObject({ blockedBy: null, contains: 0 });
    expect(items.get(ideaOnOther)).toMatchObject({ blockedBy: 'lane' });
    expect(items.get(onOther)).toMatchObject({ blockedBy: 'board' });
    expect(items.get(other)).toMatchObject({ blockedBy: null, contains: 0 });
    // The idea goes with its older thought, not on its own date.
    expect(items.get(idea)!.purgeAt).toBe(items.get(lane)!.purgeAt);
    expect(await attempt(a.ctx, { type: 'note.restore', id: idea })).toMatchObject({ status: 'rejected', error: { code: 'invalid', message: 'restore its column first' } });

    await ok(a.ctx, { type: 'lane.restore', id: lane }, { type: 'board.restore', id: other });
    items = await byId();
    expect(items.get(idea)).toMatchObject({ blockedBy: null });
    expect(items.get(onOther)).toMatchObject({ blockedBy: null });
    expect(items.get(ideaOnOther)).toMatchObject({ blockedBy: 'lane' });
    expect(items.has(lane)).toBe(false);
    expect(items.has(other)).toBe(false);
  });

  it('returns at most its limit, newest first, and says there is more', async () => {
    const a = await newAccount();
    const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const ids = Array.from({ length: 5 }, () => newId());
    await ok(a.ctx, ...ids.map((id, i): Op => ({ type: 'note.create', id, laneId: lane.id, title: `n${i}` })), ...ids.map((id): Op => ({ type: 'note.delete', id })));
    for (const [i, id] of ids.entries()) await age('notes', id, 10 - i);

    const cut = await listTrash(a.workspaceId, { limit: 3 }, pools().app);
    expect(cut.more).toBe(true);
    expect(cut.items.map((i) => i.id)).toEqual([ids[4], ids[3], ids[2]]);
    const all = await listTrash(a.workspaceId, { limit: 5 }, pools().app);
    expect(all.more).toBe(false);
    expect(all.items).toHaveLength(5);
    expect(TRASH_LIST_LIMIT).toBe(200);
    // No caller gets past the cap.
    expect((await listTrash(a.workspaceId, { limit: 10_000 }, pools().app)).items.length).toBeLessThanOrEqual(TRASH_LIST_LIMIT);
  });
});
