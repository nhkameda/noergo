import { diff_match_patch } from 'diff-match-patch';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { sql, withWorkspace, type Database } from '../src/db';
import { newId } from '../src/ids';
import type { ChangeEffect } from '../src/ops/apply';
import { executeOps, type OpOutcome } from '../src/ops/execute';
import type { Op } from '../src/ops/schema';
import { readFile, storeImage } from '../src/files';
import { createApiToken, principalFromToken } from '../src/agents';
import { excerptOf } from '../src/dto';
import { LIMITS } from '../src/limits';
import { activity, changesSince, getNote, search, snapshot, thoughtDetail } from '../src/read';
import { SEED } from '../src/seed';
import { thoughtTree } from '../src/tree';
import type { Locale } from '../src/db/types';
import { closePools, newAccount, pools, recordingDb, testDb } from './fixtures';

/** SQLSTATE insufficient_privilege, raised when a row fails a row-level security policy. */
const RLS_VIOLATION = '42501';

const run = (ctx: Parameters<typeof executeOps>[0], ...ops: Op[]) =>
  executeOps(ctx, ops.map((op) => ({ opId: newId(), op })), pools().app);

function applied(o: OpOutcome | undefined) {
  if (!o || o.status !== 'applied') throw new Error(`expected applied, got ${JSON.stringify(o)}`);
  return o;
}

describe.skipIf(!testDb)('database', () => {
  afterAll(closePools);

  describe('row-level security', () => {
    it('returns nothing and refuses writes without a workspace context', async () => {
      await newAccount();
      const { app, jobs } = pools();
      const all = await jobs.selectFrom('notes').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
      expect(Number(all.n)).toBeGreaterThan(0);
      const seen = await app.selectFrom('notes').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
      expect(Number(seen.n)).toBe(0);
      const lane = await jobs.selectFrom('lanes').select(['id', 'workspace_id']).limit(1).executeTakeFirstOrThrow();
      await expect(
        app.insertInto('notes').values({ id: newId(), workspace_id: lane.workspace_id, lane_id: lane.id, position: 'a0' }).execute(),
      ).rejects.toMatchObject({ code: RLS_VIOLATION });
    });

    it('keeps one workspace out of another, even with a forged workspace_id', async () => {
      const a = await newAccount();
      const b = await newAccount();
      const { app } = pools();
      const rows = await withWorkspace(a.workspaceId, (tx) => tx.selectFrom('notes').select('workspace_id').where('workspace_id', '=', b.workspaceId).execute(), { db: app });
      expect(rows).toEqual([]);
      const laneB = (await snapshot(b.workspaceId, app)).lanes[0]!;
      await expect(
        withWorkspace(a.workspaceId, (tx) => tx.insertInto('notes').values({ id: newId(), workspace_id: b.workspaceId, lane_id: laneB.id, position: 'a0' }).execute(), { db: app }),
      ).rejects.toMatchObject({ code: RLS_VIOLATION });
    });

    it('answers not_found for every op that names an object of another workspace', async () => {
      const a = await newAccount();
      const b = await newAccount();
      const sb = await snapshot(b.workspaceId, pools().app);
      const board = sb.boards[0]!.id;
      const lane = sb.lanes[0]!.id;
      const note = sb.notes[0]!.id;
      const link = sb.links[0]!.id;
      const ops: Op[] = [
        { type: 'board.update', id: board, title: 'x' },
        { type: 'board.move', id: board, place: { at: 'top' } },
        { type: 'board.delete', id: board },
        { type: 'lane.create', id: newId(), boardId: board, title: 'x' },
        { type: 'lane.update', id: lane, title: 'x' },
        { type: 'lane.delete', id: lane },
        { type: 'note.create', id: newId(), laneId: lane, title: 'x' },
        { type: 'note.update', id: note, title: 'x' },
        { type: 'note.move', id: note, laneId: lane, place: { at: 'top' } },
        { type: 'note.delete', id: note },
        { type: 'note.restore', id: note },
        { type: 'link.create', id: newId(), from: { kind: 'note', id: note }, to: { kind: 'lane', id: lane } },
        { type: 'link.update', id: link, label: 'x' },
        { type: 'link.delete', id: link },
        { type: 'link.restore', id: link },
        { type: 'layout.set', viewKind: 'lane_map', viewId: lane, nodes: [{ kind: 'note', id: note, x: 0, y: 0 }] },
        { type: 'layout.set', viewKind: 'graph', viewId: b.workspaceId, nodes: [{ kind: 'note', id: note, x: 0, y: 0 }] },
      ];
      const out = await run(a.ctx, ...ops);
      for (const [i, o] of out.entries()) {
        expect(o.status, ops[i]!.type).toBe('rejected');
        expect(o.status !== 'applied' && o.error.code, ops[i]!.type).toBe('not_found');
      }
      // Moving an own note into a foreign column, or linking to a foreign note, too.
      const sa = await snapshot(a.workspaceId, pools().app);
      const [m, l] = await run(
        a.ctx,
        { type: 'note.move', id: sa.notes[0]!.id, laneId: lane, place: { at: 'top' } },
        { type: 'link.create', id: newId(), from: { kind: 'note', id: sa.notes[0]!.id }, to: { kind: 'note', id: note } },
      );
      expect(m!.status !== 'applied' && m!.error.code).toBe('not_found');
      expect(l!.status !== 'applied' && l!.error.code).toBe('not_found');
      expect((await snapshot(b.workspaceId, pools().app)).seq).toBe(sb.seq);
    });
  });

  describe('change log', () => {
    it('replays a repeated opId instead of applying it twice', async () => {
      const a = await newAccount();
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      const env = { opId: newId(), op: { type: 'note.create' as const, id: newId(), laneId: lane, title: 'once' } };
      const [first] = await executeOps(a.ctx, [env], pools().app);
      const [second] = await executeOps(a.ctx, [env], pools().app);
      expect(second).toEqual(first);
      const notes = (await snapshot(a.workspaceId, pools().app)).notes.filter((n) => n.title === 'once');
      expect(notes).toHaveLength(1);
    });

    it('numbers concurrent writes without gaps, in commit order', async () => {
      const a = await newAccount();
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      const writers = Array.from({ length: 24 }, (_, i) => run(a.ctx, { type: 'note.create', id: newId(), laneId: lane, title: `w${i}` }));
      const seqs = (await Promise.all(writers)).map(([o]) => applied(o).seq!).sort((x, y) => x - y);
      expect(seqs).toEqual(Array.from({ length: 24 }, (_, i) => seqs[0]! + i));
      const page = await changesSince(a.workspaceId, seqs[0]! - 1, 500, pools().app);
      expect(page.reset).toBe(false);
      if (!page.reset) expect(page.changes.map((c) => c.seq)).toEqual(seqs);
    });

    it('spends no seq on an op that changes nothing', async () => {
      const a = await newAccount();
      const s = await snapshot(a.workspaceId, pools().app);
      const board = s.boards[0]!;
      const [o] = await run(a.ctx, { type: 'board.update', id: board.id, title: board.title });
      expect(applied(o).seq).toBeNull();
      expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(s.seq);
    });

    it('spends no seq on a layout that did not move', async () => {
      const a = await newAccount();
      const s = await snapshot(a.workspaceId, pools().app);
      const lane = s.lanes[0]!.id;
      const node = { kind: 'note' as const, id: s.notes[0]!.id, x: 10, y: -20, shape: 'diamond' as const };
      applied((await run(a.ctx, { type: 'layout.set', viewKind: 'lane_map', viewId: lane, nodes: [node] }))[0]);
      const after = (await snapshot(a.workspaceId, pools().app)).seq;
      const [again] = await run(a.ctx, { type: 'layout.set', viewKind: 'lane_map', viewId: lane, nodes: [node] });
      expect(applied(again).seq).toBeNull();
      expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(after);
      const [moved] = await run(a.ctx, { type: 'layout.set', viewKind: 'lane_map', viewId: lane, nodes: [{ ...node, x: 11 }] });
      expect(applied(moved).effects).toHaveLength(1);
    });

    it('restores a deleted link, unless its twin was made meanwhile', async () => {
      const a = await newAccount();
      const s = await snapshot(a.workspaceId, pools().app);
      const lane = s.lanes[0]!.id;
      const [n1, n2] = s.notes.filter((n) => n.laneId === lane);
      const id = newId();
      const pair = { from: { kind: 'note' as const, id: n1!.id }, to: { kind: 'note' as const, id: n2!.id } };
      await run(a.ctx, { type: 'link.create', id, ...pair }, { type: 'link.delete', id });
      const [back] = await run(a.ctx, { type: 'link.restore', id });
      expect(applied(back).effects[0]).toMatchObject({ kind: 'link', data: { id, deletedAt: null } });
      expect(applied((await run(a.ctx, { type: 'link.restore', id }))[0]).seq).toBeNull();

      const twin = newId();
      await run(a.ctx, { type: 'link.delete', id }, { type: 'link.create', id: twin, ...pair });
      expect(applied((await run(a.ctx, { type: 'link.restore', id }))[0]).seq).toBeNull();
      const alive = (await snapshot(a.workspaceId, pools().app)).links.filter((l) => l.from.id === n1!.id && l.to.id === n2!.id);
      expect(alive.map((l) => l.id)).toEqual([twin]);

      // Its ends in the trash: the link waits for them.
      await run(a.ctx, { type: 'link.delete', id: twin }, { type: 'note.delete', id: n2!.id });
      const [blocked] = await run(a.ctx, { type: 'link.restore', id: twin });
      expect(blocked!.status !== 'applied' && blocked!.error.code).toBe('not_found');
    });

    it('asks a client that is too far behind to reload', async () => {
      const a = await newAccount();
      const s = await snapshot(a.workspaceId, pools().app);
      expect(await changesSince(a.workspaceId, s.seq + 5, 500, pools().app)).toEqual({ reset: true });
    });

    it('cuts a page by bytes in the database, says there is more, and the next page goes on without a gap', async () => {
      const a = await newAccount();
      const { app } = pools();
      const s = await snapshot(a.workspaceId, app);
      const note = s.notes[0]!;
      for (let i = 0; i < 6; i++) applied((await run(a.ctx, { type: 'note.update', id: note.id, appendText: String(i).repeat(3000) }))[0]);
      const sizes = await withWorkspace(
        a.workspaceId,
        (tx) => tx.selectFrom('changes').select(['seq', sql<number>`octet_length(effects::text)`.as('size')]).where('workspace_id', '=', a.workspaceId).where('seq', '>', s.seq).orderBy('seq').execute(),
        { db: app },
      );
      expect(sizes).toHaveLength(6);
      // Room for two changes: the third would start at the budget.
      const budget = sizes[0]!.size + sizes[1]!.size;
      const rec = recordingDb();
      try {
        const first = await changesSince(a.workspaceId, s.seq, 500, rec.db, budget);
        if (first.reset) throw new Error('unexpected reset');
        expect(first.changes.map((c) => c.seq)).toEqual([s.seq + 1, s.seq + 2]);
        expect(first.more).toBe(true);
        // The rows past the budget never left PostgreSQL.
        const read = rec.received.filter((r) => r.rows.some((row) => 'effects' in row)).flatMap((r) => r.rows);
        expect(read.map((row) => row.seq)).toEqual([s.seq + 1, s.seq + 2]);
      } finally {
        await rec.db.destroy();
      }

      const seen: number[] = [];
      let from = s.seq;
      for (let pages = 0; pages < 10; pages++) {
        const page = await changesSince(a.workspaceId, from, 500, app, budget);
        if (page.reset) throw new Error('unexpected reset');
        seen.push(...page.changes.map((c) => c.seq));
        from = page.seq;
        if (!page.more) break;
      }
      expect(seen).toEqual(sizes.map((r) => r.seq));
      expect(from).toBe(s.seq + 6);
    });

    it('sends a change larger than the whole budget alone, so the stream still moves on', async () => {
      const a = await newAccount();
      const { app } = pools();
      const s = await snapshot(a.workspaceId, app);
      const note = s.notes[0]!;
      for (let i = 0; i < 3; i++) applied((await run(a.ctx, { type: 'note.update', id: note.id, appendText: String(i).repeat(3000) }))[0]);
      const seen: number[] = [];
      let from = s.seq;
      for (let pages = 0; pages < 10; pages++) {
        const page = await changesSince(a.workspaceId, from, 500, app, 1);
        if (page.reset) throw new Error('unexpected reset');
        expect(page.changes.length).toBeLessThanOrEqual(1);
        seen.push(...page.changes.map((c) => c.seq));
        from = page.seq;
        if (!page.more) break;
      }
      expect(seen).toEqual([s.seq + 1, s.seq + 2, s.seq + 3]);
    });

    it('reads only titles for the activity feed, never bodies', async () => {
      const a = await newAccount();
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      const id = newId();
      await run(a.ctx, { type: 'note.create', id, laneId: lane, title: 'Long one', body: 'q'.repeat(20_000) });
      await run(a.ctx, { type: 'note.update', id, appendText: 'r'.repeat(20_000) });
      const rec = recordingDb();
      try {
        const items = await activity(a.workspaceId, { limit: 2 }, rec.db);
        expect(items.map((i) => [i.op, i.title])).toEqual([
          ['note.update', 'Long one'],
          ['note.create', 'Long one'],
        ]);
        const read = JSON.stringify(rec.received.map((r) => r.rows));
        expect(read).not.toContain('qqqqqqqqqq');
        expect(read).not.toContain('rrrrrrrrrr');
      } finally {
        await rec.db.destroy();
      }
    });

    it('logs a note as it was without its body, and as it is in full', async () => {
      const a = await newAccount();
      const { app } = pools();
      const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
      const id = newId();
      await run(a.ctx, { type: 'note.create', id, laneId: lane, title: 'Log', body: 'first text' });
      const [o] = await run(a.ctx, { type: 'note.update', id, appendText: 'second' });
      const row = await withWorkspace(a.workspaceId, (tx) => tx.selectFrom('changes').select('effects').where('workspace_id', '=', a.workspaceId).where('seq', '=', applied(o).seq!).executeTakeFirstOrThrow(), { db: app });
      const [e] = row.effects as ChangeEffect[];
      expect(e!.before).toMatchObject({ kind: 'note', data: { id, title: 'Log', excerpt: 'first text', bodyLength: 10 } });
      expect(e!.before!.data).not.toHaveProperty('body');
      expect(e!.after).toMatchObject({ kind: 'note', data: { id, body: 'first text\nsecond', bodyLength: 17 } });
      // The answer to the op, and so the live stream, still carry the new body.
      expect(applied(o).effects[0]).toMatchObject({ kind: 'note', data: { body: 'first text\nsecond' } });
      const page = await changesSince(a.workspaceId, applied(o).seq! - 1, 500, app);
      expect(!page.reset && page.changes[0]!.effects[0]).toMatchObject({ kind: 'note', data: { body: 'first text\nsecond' } });
    });
  });

  describe('note bodies', () => {
    it('refuses a stale full replace and reports the current version', async () => {
      const a = await newAccount();
      const note = (await snapshot(a.workspaceId, pools().app)).notes[0]!;
      applied((await run(a.ctx, { type: 'note.update', id: note.id, body: 'agent', baseVersion: note.version }))[0]);
      const [o] = await run(a.ctx, { type: 'note.update', id: note.id, body: 'person', baseVersion: note.version });
      expect(o!.status).toBe('conflict');
      expect(o!.status === 'conflict' && o!.error.details?.currentVersion).toBe(note.version + 1);
    });

    it('appends, replaces a unique passage, and refuses an ambiguous one', async () => {
      const a = await newAccount();
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      const id = newId();
      await run(a.ctx, { type: 'note.create', id, laneId: lane, title: 'Diário', body: 'um dois' });
      applied((await run(a.ctx, { type: 'note.update', id, appendText: 'três' }))[0]);
      applied((await run(a.ctx, { type: 'note.update', id, replaceText: { old: 'dois', new: '2' } }))[0]);
      expect((await getNote(a.workspaceId, id, pools().app)).note.body).toBe('um 2\ntrês');
      await run(a.ctx, { type: 'note.update', id, appendText: 'um' });
      const [o] = await run(a.ctx, { type: 'note.update', id, replaceText: { old: 'um', new: 'x' } });
      expect(o!.status !== 'applied' && o!.error.code).toBe('invalid');
    });

    describe('patches', () => {
      // The editor's patches (apps/web text-sync.ts): against the body it last saw.
      const dmp = new diff_match_patch();
      const makePatch = (from: string, to: string) => dmp.patch_toText(dmp.patch_make(from, to));
      const words = 'an idea keeps its place while people and agents write beside it on the board map column'.split(' ');
      const prose = (length: number) => {
        let s = '';
        for (let i = 0, r = 1; s.length < length; i++) {
          r = (r * 1103515245 + 12345) % 2 ** 31;
          s += words[r % words.length] + (i % 17 === 16 ? '.\n' : ' ');
        }
        return s.slice(0, length);
      };
      const newNote = async (ctx: Parameters<typeof run>[0], body: string) => {
        const lane = (await snapshot(ctx.workspaceId, pools().app)).lanes[0]!.id;
        const id = newId();
        await run(ctx, { type: 'note.create', id, laneId: lane, title: 'Long', body });
        return (await getNote(ctx.workspaceId, id, pools().app)).note;
      };

      it('applies a long edit, and an edit made before an agent wrote above it', async () => {
        const a = await newAccount();
        const base = 'Notes from the review\n' + prose(95_000);
        const note = await newNote(a.ctx, base);
        const edited = base.slice(0, 40_000) + 'A sentence typed in the middle. ' + base.slice(40_000, 90_000) + base.slice(90_500);
        applied((await run(a.ctx, { type: 'note.update', id: note.id, baseVersion: note.version, bodyPatch: makePatch(base, edited) }))[0]);
        expect((await getNote(a.workspaceId, note.id, pools().app)).note.body).toBe(edited);

        // An agent writes at the top; the person's next save is still against `edited`.
        const agent = { ...a.ctx, actorKind: 'agent' as const };
        applied((await run(agent, { type: 'note.update', id: note.id, replaceText: { old: 'Notes from the review\n', new: 'Agent heading.\nNotes from the review\n' } }))[0]);
        const typed = edited.slice(0, 70_000) + 'And another one further down. ' + edited.slice(70_000);
        applied((await run(a.ctx, { type: 'note.update', id: note.id, baseVersion: note.version + 1, bodyPatch: makePatch(edited, typed) }))[0]);
        expect((await getNote(a.workspaceId, note.id, pools().app)).note.body).toBe('Agent heading.\n' + typed);
      });

      it('gives up quickly on hunks that are nowhere near where they say', async () => {
        const a = await newAccount();
        const note = await newNote(a.ctx, 'a'.repeat(LIMITS.noteBody));
        const hunk = `@@ -99990,32 +99990,32 @@\n-${'b'.repeat(32)}\n+${'c'.repeat(32)}\n`;
        const bodyPatch = hunk.repeat(Math.floor((LIMITS.noteBody * 2) / hunk.length));
        const op: Op = { type: 'note.update', id: note.id, baseVersion: note.version, bodyPatch };
        const started = performance.now();
        const outcomes = await run(a.ctx, op, op);
        // Searching for each of the 2,000 hunks took about a second per op.
        expect(performance.now() - started).toBeLessThan(1000);
        expect(outcomes.map((o) => o.status)).toEqual(['conflict', 'conflict']);
      });

      it('diffs a large deletion that differs a little from the note without stalling', async () => {
        const a = await newAccount();
        const n = LIMITS.noteBody - 100;
        const note = await newNote(a.ctx, `wxyz${'a'.repeat(n)}cklmn`);
        // The note has an extra c where the patch has an extra b: close enough to apply.
        const bodyPatch = `@@ -1,${n + 9} +1,8 @@\n wxyz\n-b${'a'.repeat(n)}\n klmn\n`;
        const started = performance.now();
        const [o] = await run(a.ctx, { type: 'note.update', id: note.id, baseVersion: note.version, bodyPatch });
        // diff-match-patch's half-match shortcut took over a second on this text.
        expect(performance.now() - started).toBeLessThan(1000);
        // Whether the diff fits the time a patch has depends on the machine: it applies, or it
        // is a conflict for the editor to merge. Either way the note is whole.
        const body = (await getNote(a.workspaceId, note.id, pools().app)).note.body;
        if (o!.status === 'applied') expect(body).toBe('wxyzklmn');
        else {
          expect(o!.status).toBe('conflict');
          expect(body).toBe(note.body);
        }
      });
    });

    it('keeps a revision before an agent rewrites a note', async () => {
      const a = await newAccount();
      const note = (await snapshot(a.workspaceId, pools().app)).notes[0]!;
      const agent = { ...a.ctx, actorKind: 'agent' as const };
      await run(agent, { type: 'note.update', id: note.id, appendText: 'by agent' });
      const revs = await withWorkspace(a.workspaceId, (tx) => tx.selectFrom('note_revisions').select(['version', 'body']).where('note_id', '=', note.id).execute(), { db: pools().app });
      expect(revs).toEqual([{ version: note.version, body: note.body }]);
    });

    it('keeps a revision of each note a rename rewrites, by the same rule: always for an agent, by the window for a person', async () => {
      const a = await newAccount();
      const { app } = pools();
      const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
      const { token } = await createApiToken(a.userId, { name: 'script', readOnly: false }, app);
      const agent = { workspaceId: a.workspaceId, actorId: (await principalFromToken(token, app))!.actorId, actorKind: 'token' as const };
      const [target, src] = [newId(), newId()];
      await run(a.ctx, { type: 'note.create', id: target, laneId: lane, title: 'Target' }, { type: 'note.create', id: src, laneId: lane, title: 'Source', body: 'see [[Target]]' });
      const revisions = () =>
        withWorkspace(a.workspaceId, (tx) => tx.selectFrom('note_revisions').select(['version', 'body', 'actor_id']).where('note_id', '=', src).orderBy('version').execute(), { db: app });
      const source = async () => (await getNote(a.workspaceId, src, app)).note;

      // The person renames: the note is theirs and was written within the window, so none.
      const v1 = (await source()).version;
      await run(a.ctx, { type: 'note.update', id: target, title: 'Goal' });
      expect(await source()).toMatchObject({ body: 'see [[Goal]]', version: v1 + 1 });
      expect(await revisions()).toEqual([]);

      // An agent renames: the note it rewrites keeps the person's text from before.
      await run(agent, { type: 'note.update', id: target, title: 'Aim' });
      expect(await source()).toMatchObject({ body: 'see [[Aim]]', version: v1 + 2 });
      expect(await revisions()).toEqual([{ version: v1 + 1, body: 'see [[Goal]]', actor_id: a.ctx.actorId }]);

      // The person renames over the agent's text: someone else wrote it last, so one is cut.
      await run(a.ctx, { type: 'note.update', id: target, title: 'End' });
      expect((await source()).body).toBe('see [[End]]');
      expect((await revisions()).at(-1)).toEqual({ version: v1 + 2, body: 'see [[Aim]]', actor_id: agent.actorId });
    });
  });

  describe('snapshot', () => {
    it('reads a long note as its excerpt and length, never its body nor fts', async () => {
      const a = await newAccount();
      const { app } = pools();
      const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
      const long = newId();
      const spaced = newId();
      const short = newId();
      const longBody = 'word '.repeat(2000);
      // Its start flattens to one letter, but the body goes on: the excerpt must say so.
      const spacedBody = `a${' \n'.repeat(400)}${'b'.repeat(5000)}`;
      await run(
        a.ctx,
        { type: 'note.create', id: long, laneId: lane, title: 'Long', body: longBody },
        { type: 'note.create', id: spaced, laneId: lane, title: 'Spaced', body: spacedBody },
        { type: 'note.create', id: short, laneId: lane, title: 'Short', body: 'just this' },
      );
      const rec = recordingDb();
      try {
        const notes = new Map((await snapshot(a.workspaceId, rec.db)).notes.map((n) => [n.id, n]));
        // What PostgreSQL sent: no fts, and no long body.
        for (const row of rec.received.flatMap((r) => r.rows)) expect(row).not.toHaveProperty('fts');
        const read = JSON.stringify(rec.received.map((r) => r.rows));
        expect(read).not.toContain('word '.repeat(150));
        expect(read).not.toContain('b'.repeat(1000));

        expect(notes.get(long)).not.toHaveProperty('body');
        expect(notes.get(long)).toMatchObject({ excerpt: excerptOf(longBody), bodyLength: longBody.length });
        expect(notes.get(spaced)).not.toHaveProperty('body');
        expect(notes.get(spaced)).toMatchObject({ excerpt: 'a…', bodyLength: spacedBody.length });
        expect(notes.get(short)).toMatchObject({ body: 'just this', excerpt: 'just this', bodyLength: 9 });
      } finally {
        await rec.db.destroy();
      }
    });

    it('stops carrying bodies past its budget, most recently updated first', async () => {
      const a = await newAccount();
      const { app } = pools();
      const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
      const ids = Array.from({ length: 5 }, () => newId());
      const bodyOf = (i: number) => `${i} ${'x'.repeat(998)}`;
      await run(a.ctx, ...ids.map((id, i) => ({ type: 'note.create' as const, id, laneId: lane, title: `n${i}`, body: bodyOf(i) })));
      const tiny = newId();
      await run(a.ctx, { type: 'note.create', id: tiny, laneId: lane, title: 'Tiny', body: 'short' });
      // The last of `ids` is the most recently updated, after every other note.
      await withWorkspace(
        a.workspaceId,
        async (tx) => {
          for (const [i, id] of [tiny, ...ids].entries()) await tx.updateTable('notes').set({ updated_at: new Date(Date.now() + 60_000 * (i + 1)) }).where('workspace_id', '=', a.workspaceId).where('id', '=', id).execute();
        },
        { db: app },
      );
      // Room for two bodies of 1,000 bytes.
      const notes = new Map((await snapshot(a.workspaceId, app, 2500)).notes.map((n) => [n.id, n]));
      expect(ids.map((id) => notes.get(id)!.body !== undefined)).toEqual([false, false, false, true, true]);
      for (const [i, id] of ids.entries()) expect(notes.get(id)).toMatchObject({ excerpt: excerptOf(bodyOf(i)), bodyLength: 1000 });
      // A body no longer than the excerpt's source travels anyway: sending its start would cost as much.
      expect(notes.get(tiny)).toMatchObject({ body: 'short' });
      // Under the real budget, every one of them travels whole, as before.
      const all = new Map((await snapshot(a.workspaceId, app)).notes.map((n) => [n.id, n]));
      expect(ids.map((id) => all.get(id)!.body)).toEqual(ids.map((_, i) => bodyOf(i)));
    });
  });

  describe('wikilinks', () => {
    it('links when the target appears later, and follows renames', async () => {
      const a = await newAccount('pt-BR');
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      const src = newId();
      const dst = newId();
      await run(a.ctx, { type: 'note.create', id: src, laneId: lane, title: 'Origem', body: 'ver [[Destino futuro]]' });
      expect((await getNote(a.workspaceId, src, pools().app)).outgoing).toEqual([]);
      await run(a.ctx, { type: 'note.create', id: dst, laneId: lane, title: 'Destino futuro' });
      const out = (await getNote(a.workspaceId, src, pools().app)).outgoing;
      expect(out.map((l) => [l.to.id, l.origin])).toEqual([[dst, 'wikilink']]);
      await run(a.ctx, { type: 'note.update', id: dst, title: 'Destino' });
      const after = await getNote(a.workspaceId, src, pools().app);
      expect(after.note.body).toBe('ver [[Destino]]');
      expect(after.outgoing.map((l) => l.to.id)).toEqual([dst]);
      expect((await getNote(a.workspaceId, dst, pools().app)).incoming.map((l) => l.from.id)).toEqual([src]);
    });

    it('rewrites no more text than its budget on a rename, oldest notes first, and the rename still applies', async () => {
      const a = await newAccount();
      const { app } = pools();
      const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
      const hub = newId();
      await run(a.ctx, { type: 'note.create', id: hub, laneId: lane, title: 'Hub' });
      // Ten bodies fit in the budget, the eleventh does not.
      const length = 95_000;
      const sources = Array.from({ length: Math.floor(LIMITS.renameRewriteChars / length) + 1 }, () => newId());
      expect(sources).toHaveLength(11);
      for (const id of sources) applied((await run(a.ctx, { type: 'note.create', id, laneId: lane, title: `s ${id}`, body: `[[Hub]] ${'x'.repeat(length - 8)}` }))[0]);

      const [o] = await run(a.ctx, { type: 'note.update', id: hub, title: 'Centre' });
      const seq = applied(o).seq!;
      const heads = [];
      for (const id of sources) heads.push((await getNote(a.workspaceId, id, app)).note.body!.slice(0, 11));
      expect(heads).toEqual([...Array<string>(10).fill('[[Centre]] '), '[[Hub]] xxx']);
      // The one past the budget is left as it was: its text, and its link to the note by id.
      const last = await getNote(a.workspaceId, sources[10]!, app);
      expect(last.note.version).toBe(1);
      expect(last.outgoing.map((l) => [l.to.id, l.origin])).toEqual([[hub, 'wikilink']]);
      const size = await withWorkspace(
        a.workspaceId,
        (tx) => tx.selectFrom('changes').select(sql<number>`octet_length(effects::text)`.as('n')).where('workspace_id', '=', a.workspaceId).where('seq', '=', seq).executeTakeFirstOrThrow(),
        { db: app },
      );
      expect(size.n).toBeGreaterThan(10 * length);
      expect(size.n).toBeLessThan(1.1 * LIMITS.renameRewriteChars);
    });

    it('resolves the seeded tour link', async () => {
      const a = await newAccount('zh-CN');
      const s = await snapshot(a.workspaceId, pools().app);
      expect(s.links.filter((l) => l.origin === 'wikilink')).toHaveLength(1);
      expect(s.seq).toBe(0);
    });
  });

  describe('the first board', () => {
    /** The shape of a new account's board, with titles and ids left out, and what the tree of its last thought says. */
    async function firstBoard(locale: Locale) {
      const a = await newAccount(locale);
      const s = await snapshot(a.workspaceId, pools().app);
      const lanes = [...s.lanes].sort((x, y) => (x.position < y.position ? -1 : 1));
      const last = lanes.at(-1)!;
      const t = await thoughtDetail(a.workspaceId, last.id, pools().app);
      const tree = thoughtTree(last.id, t.ideas, t.links);
      const counter = await withWorkspace(a.workspaceId, (tx) => tx.selectFrom('workspaces').select('note_count').where('id', '=', a.workspaceId).executeTakeFirstOrThrow(), { db: pools().app });
      return { s, lanes, last, t, tree, noteCount: counter.note_count };
    }

    it('has four thoughts in every language, the last a tree with branches, and counts every note', async () => {
      const shapes: unknown[] = [];
      for (const locale of ['pt-BR', 'en', 'zh-CN'] as const) {
        const { s, lanes, last, t, tree, noteCount } = await firstBoard(locale);
        expect(s.seq).toBe(0);
        expect(lanes.map((l) => l.title)).toEqual(SEED[locale].lanes.map((l) => l.title));
        expect(lanes).toHaveLength(4);
        expect(noteCount).toBe(s.notes.length);

        // Each idea has exactly one link in: from the centre for a main branch, from an idea of
        // this thought for the rest, the shapes add_notes writes. No link goes into the centre.
        const ids = new Set(t.ideas.map((n) => n.id));
        for (const n of t.ideas) {
          const into = t.links.filter((l) => l.to.kind === 'note' && l.to.id === n.id);
          expect(into).toHaveLength(1);
          const from = into[0]!.from;
          expect(from.kind === 'lane' ? from.id === last.id : ids.has(from.id)).toBe(true);
        }
        expect(t.links.filter((l) => l.to.kind === 'lane')).toHaveLength(0);
        expect(t.layout).toHaveLength(0);

        // No loop: every idea climbs to a main branch, and the main branches are exactly the
        // ideas linked from the centre. The column already lists the tree in its order.
        const mains = t.links.filter((l) => l.from.kind === 'lane').map((l) => `note:${l.to.id}`);
        for (const n of t.ideas) {
          let k = `note:${n.id}`;
          for (let steps = 0; tree.parent.has(k); steps++) {
            expect(steps).toBeLessThan(t.ideas.length);
            k = tree.parent.get(k)!;
          }
          expect(mains).toContain(k);
        }
        expect([...tree.depth].filter(([, d]) => d === 0).map(([k]) => k)).toEqual(mains);
        expect(tree.order).toEqual(t.ideas.map((n) => `note:${n.id}`));
        expect(mains.length).toBeGreaterThanOrEqual(3);
        expect(mains.length).toBeLessThanOrEqual(4);
        for (const m of mains) expect(t.links.filter((l) => l.from.kind === 'note' && `note:${l.from.id}` === m).length).toBeGreaterThanOrEqual(2);
        expect(t.ideas.length).toBeGreaterThanOrEqual(9);
        expect(t.ideas.length).toBeLessThanOrEqual(12);
        expect(t.ideas.some((n) => n.doneAt !== null)).toBe(true);
        expect(t.ideas.some((n) => n.tags.length > 0)).toBe(true);

        // The other thoughts are plain columns: nothing hangs from their centre.
        for (const l of lanes.slice(0, -1)) expect(s.links.some((k) => k.from.kind === 'lane' && k.from.id === l.id)).toBe(false);

        shapes.push({
          lanes: lanes.map((l) => s.notes.filter((n) => n.laneId === l.id).length),
          tree: tree.order.map((k) => {
            const n = t.ideas.find((i) => `note:${i.id}` === k)!;
            return [tree.depth.get(k), n.bodyLength > 0, n.tags.length, n.doneAt !== null];
          }),
        });
      }
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
    });
  });

  describe('search', () => {
    it('ignores accents and finds Chinese by substring', async () => {
      const a = await newAccount('zh-CN');
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!.id;
      await run(
        a.ctx,
        { type: 'note.create', id: newId(), laneId: lane, title: 'Plano de ação', body: 'revisar orçamento' },
        { type: 'note.create', id: newId(), laneId: lane, title: '会议记录', body: '讨论下周的产品发布计划' },
      );
      expect((await search(a.workspaceId, 'acao', {}, pools().app)).map((h) => h.title)).toContain('Plano de ação');
      expect((await search(a.workspaceId, 'orcamento', {}, pools().app)).map((h) => h.title)).toContain('Plano de ação');
      expect((await search(a.workspaceId, '发布', {}, pools().app)).map((h) => h.title)).toEqual(['会议记录']);
      expect(await search(a.workspaceId, '%', {}, pools().app)).toEqual([]);
    });

    it('runs the searches of one workspace one at a time, so they cannot hold the whole pool', async () => {
      const a = await newAccount();
      const b = await newAccount();
      // A pool that counts the connections checked out at once.
      const pool = new pg.Pool({ connectionString: testDb!.appUrl, max: 10 });
      // Connected beforehand, so that what overlaps is the searches, not the handshakes.
      for (const c of await Promise.all(Array.from({ length: 8 }, () => pool.connect()))) c.release();
      let out = 0;
      let most = 0;
      pool.on('acquire', () => (most = Math.max(most, ++out)));
      pool.on('release', () => out--);
      const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
      try {
        // Two letters: the substring match, which reads every body of the workspace.
        const alone = await search(a.workspaceId, 'zq', {}, db);
        most = 0;
        const together = await Promise.all(Array.from({ length: 8 }, () => search(a.workspaceId, 'zq', {}, db)));
        expect(together).toEqual(Array(8).fill(alone));
        expect(most).toBe(1);

        // Another workspace does not wait for this one.
        most = 0;
        await Promise.all([search(a.workspaceId, 'zq', {}, db), search(b.workspaceId, 'zq', {}, db)]);
        expect(most).toBe(2);

        // One runs and 16 wait; the rest are refused rather than queued.
        const many = await Promise.allSettled(Array.from({ length: 20 }, () => search(a.workspaceId, 'zq', {}, db)));
        expect(many.map((r) => (r.status === 'rejected' ? (r.reason as { code: string }).code : 'ok'))).toEqual([...Array(17).fill('ok'), ...Array(3).fill('rate_limited')]);
      } finally {
        await db.destroy();
      }
    });
  });

  describe('column covers', () => {
    const png = (n: number) => ({ bytes: new Uint8Array([137, 80, 78, 71, n, n, n]), mime: 'image/png' as const, width: 300, height: 100 });

    it('stores an image once, charges the quota once and refuses past it', async () => {
      const a = await newAccount();
      const first = await storeImage(a.ctx, png(1), pools().app);
      const again = await storeImage(a.ctx, png(1), pools().app);
      expect(again.id).toBe(first.id);
      const used = () => pools().jobs.selectFrom('workspaces').select('storage_bytes').where('id', '=', a.workspaceId).executeTakeFirstOrThrow();
      expect(Number((await used()).storage_bytes)).toBe(7);
      await pools().jobs.updateTable('workspaces').set({ storage_quota_bytes: 10 }).where('id', '=', a.workspaceId).execute();
      await expect(storeImage(a.ctx, png(2), pools().app)).rejects.toMatchObject({ code: 'limit_reached' });
      expect(Number((await used()).storage_bytes)).toBe(7);
      expect((await readFile(a.workspaceId, first.id, pools().app)).bytes.byteLength).toBe(7);
    });

    it('frames a cover with the size of the stored file, and only with an own image', async () => {
      const a = await newAccount();
      const b = await newAccount();
      const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
      const mine = await storeImage(a.ctx, png(3), pools().app);
      const theirs = await storeImage(b.ctx, png(4), pools().app);
      const frame = { x: 0.5, y: 0.5, z: 1.25, w: 9999, h: 1, bg: '#ffffff' };
      const [set] = await run(a.ctx, { type: 'lane.update', id: lane.id, cover: { fileId: mine.id, ...frame } });
      const after = applied(set).effects[0]!;
      expect(after.kind === 'lane' && after.data.cover).toEqual({ fileId: mine.id, x: 0.5, y: 0.5, z: 1.25, w: 300, h: 100, bg: '#ffffff' });
      // The same framing again changes nothing and takes no seq.
      const seq = (await snapshot(a.workspaceId, pools().app)).seq;
      const [same] = await run(a.ctx, { type: 'lane.update', id: lane.id, cover: { fileId: mine.id, ...frame } });
      expect(applied(same).result).toMatchObject({ unchanged: true });
      expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(seq);
      // Another workspace's image is not found, and so is its file.
      const [foreign] = await run(a.ctx, { type: 'lane.update', id: lane.id, cover: { fileId: theirs.id, ...frame } });
      expect(foreign!.status !== 'applied' && foreign!.error.code).toBe('not_found');
      await expect(readFile(a.workspaceId, theirs.id, pools().app)).rejects.toMatchObject({ code: 'not_found' });
      await expect(readFile(a.workspaceId, 'not-a-uuid', pools().app)).rejects.toMatchObject({ code: 'not_found' });
      const [off] = await run(a.ctx, { type: 'lane.update', id: lane.id, cover: null });
      const cleared = applied(off).effects[0]!;
      expect(cleared.kind === 'lane' && cleared.data.cover).toBeNull();
    });
  });

  it('keeps a thought’s website, and refuses a scriptable one even past the op schema', async () => {
    const a = await newAccount();
    const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    const [set] = await run(a.ctx, { type: 'lane.update', id: lane.id, url: 'https://noergo.com/' });
    const after = applied(set).effects[0]!;
    expect(after.kind === 'lane' && after.data.url).toBe('https://noergo.com/');
    const seq = (await snapshot(a.workspaceId, pools().app)).seq;
    const [same] = await run(a.ctx, { type: 'lane.update', id: lane.id, url: 'https://noergo.com/' });
    expect(applied(same).result).toMatchObject({ unchanged: true });
    expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(seq);
    await expect(pools().jobs.updateTable('lanes').set({ url: 'javascript:alert(1)' }).where('id', '=', lane.id).execute()).rejects.toThrow(/check constraint/);
    const [off] = await run(a.ctx, { type: 'lane.update', id: lane.id, url: null });
    const cleared = applied(off).effects[0]!;
    expect(cleared.kind === 'lane' && cleared.data.url).toBeNull();
  });

  it('folds an idea and opens it again; folding it twice changes nothing', async () => {
    const a = await newAccount();
    const note = (await snapshot(a.workspaceId, pools().app)).notes[0]!;
    expect(note.collapsed).toBe(false);
    const [fold] = await run(a.ctx, { type: 'note.update', id: note.id, collapsed: true });
    const after = applied(fold).effects[0]!;
    expect(after.kind === 'note' && after.data.collapsed).toBe(true);
    const seq = (await snapshot(a.workspaceId, pools().app)).seq;
    const [same] = await run(a.ctx, { type: 'note.update', id: note.id, collapsed: true });
    expect(applied(same).result).toMatchObject({ unchanged: true });
    expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(seq);
    const [open] = await run(a.ctx, { type: 'note.update', id: note.id, collapsed: false });
    const opened = applied(open).effects[0]!;
    expect(opened.kind === 'note' && opened.data.collapsed).toBe(false);
  });

  it('keeps a thought’s description, and the database caps it even past the op schema', async () => {
    const a = await newAccount();
    const lane = (await snapshot(a.workspaceId, pools().app)).lanes[0]!;
    expect(lane.description).toBe('');
    const [set] = await run(a.ctx, { type: 'lane.update', id: lane.id, description: 'Clients we call\nthis week' });
    const after = applied(set).effects[0]!;
    expect(after.kind === 'lane' && after.data.description).toBe('Clients we call\nthis week');
    const seq = (await snapshot(a.workspaceId, pools().app)).seq;
    const [same] = await run(a.ctx, { type: 'lane.update', id: lane.id, description: 'Clients we call\nthis week' });
    expect(applied(same).result).toMatchObject({ unchanged: true });
    expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(seq);
    await expect(pools().jobs.updateTable('lanes').set({ description: 'x'.repeat(LIMITS.laneDescription + 1) }).where('id', '=', lane.id).execute()).rejects.toThrow(/check constraint/);
    const [off] = await run(a.ctx, { type: 'lane.update', id: lane.id, description: '' });
    const cleared = applied(off).effects[0]!;
    expect(cleared.kind === 'lane' && cleared.data.description).toBe('');
  });

  it('keeps a board’s icon and background, and the database refuses what the op schema would', async () => {
    const a = await newAccount();
    const board = (await snapshot(a.workspaceId, pools().app)).boards[0]!;
    const [set] = await run(a.ctx, { type: 'board.update', id: board.id, icon: '🌱', background: '#2f9e6b', color: '#d9480f' });
    const after = applied(set).effects[0]!;
    expect(after.kind === 'board' && [after.data.icon, after.data.background, after.data.color]).toEqual(['🌱', '#2f9e6b', '#d9480f']);
    const seq = (await snapshot(a.workspaceId, pools().app)).seq;
    const [same] = await run(a.ctx, { type: 'board.update', id: board.id, icon: '🌱', background: '#2f9e6b' });
    expect(applied(same).result).toMatchObject({ unchanged: true });
    expect((await snapshot(a.workspaceId, pools().app)).seq).toBe(seq);
    await expect(pools().jobs.updateTable('boards').set({ background: 'red;x' }).where('id', '=', board.id).execute()).rejects.toThrow(/check constraint|too long/);
    await expect(pools().jobs.updateTable('boards').set({ icon: '' }).where('id', '=', board.id).execute()).rejects.toThrow(/check constraint/);
    const [off] = await run(a.ctx, { type: 'board.update', id: board.id, icon: null, background: null });
    const cleared = applied(off).effects[0]!;
    expect(cleared.kind === 'board' && [cleared.data.icon, cleared.data.background]).toEqual([null, null]);
  });

  it('keeps the order boards are moved into', async () => {
    const a = await newAccount();
    const first = (await snapshot(a.workspaceId, pools().app)).boards[0]!;
    const ids = [newId(), newId()];
    await run(a.ctx, { type: 'board.create', id: ids[0]!, title: 'Two', place: { at: 'bottom' } });
    await run(a.ctx, { type: 'board.create', id: ids[1]!, title: 'Three', icon: 'home', place: { at: 'bottom' } });
    await run(a.ctx, { type: 'board.move', id: ids[1]!, place: { before: first.id } });
    const boards = (await snapshot(a.workspaceId, pools().app)).boards;
    expect(boards.map((b) => b.title)).toEqual(['Three', first.title, 'Two']);
    expect(boards[0]!.icon).toBe('home');
  });

  it('refuses only the op that places next to a bad key already stored, and applies the rest of the batch', async () => {
    const a = await newAccount();
    const { app, jobs } = pools();
    const board = (await snapshot(a.workspaceId, app)).boards[0]!.id;
    const [lane, top, one, two, bottom] = [newId(), newId(), newId(), newId(), newId()];
    await run(
      a.ctx,
      { type: 'lane.create', id: lane, boardId: board, title: 'poisoned' },
      { type: 'note.create', id: top, laneId: lane, title: 'top', place: { position: 'Zz' } },
      { type: 'note.create', id: one, laneId: lane, title: 'one', place: { position: 'a0' } },
      { type: 'note.create', id: two, laneId: lane, title: 'two', place: { position: 'a1' } },
      { type: 'note.create', id: bottom, laneId: lane, title: 'bottom', place: { position: 'a2' } },
    );
    // Keys the op schema refuses now, as an older version let them in: the column's two ends.
    await jobs.updateTable('notes').set({ position: '0' }).where('id', '=', top).execute();
    await jobs.updateTable('notes').set({ position: 'z' }).where('id', '=', bottom).execute();
    const out = await run(
      a.ctx,
      { type: 'note.create', id: newId(), laneId: lane, title: 'under', place: { at: 'bottom' } },
      { type: 'note.create', id: newId(), laneId: lane, title: 'between', place: { after: one } },
      { type: 'note.create', id: newId(), laneId: lane, title: 'over', place: { at: 'top' } },
      { type: 'note.move', id: one, laneId: lane, place: { after: two } },
      { type: 'note.update', id: two, title: 'renamed' },
    );
    expect(out.map((o) => (o.status === 'applied' ? 'applied' : o.error.code))).toEqual(['invalid', 'applied', 'invalid', 'invalid', 'applied']);
    const titles = (await snapshot(a.workspaceId, app)).notes.filter((n) => n.laneId === lane).map((n) => n.title);
    expect(titles).toEqual(['top', 'one', 'between', 'renamed', 'bottom']);
  });

  it('keeps fractional positions in bytewise order in the database', async () => {
    const { app } = pools();
    const rows = await sql<{ p: string }>`SELECT p FROM unnest(ARRAY['a0', 'Zz', 'a0V', 'b00', 'A0']) AS p ORDER BY p`.execute(app);
    expect(rows.rows.map((r) => r.p)).toEqual(['A0', 'Zz', 'a0', 'a0V', 'b00']);
  });
});
