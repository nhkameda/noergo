import { diff_match_patch } from 'diff-match-patch';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiToken, principalFromToken } from '../src/agents';
import { newId } from '../src/ids';
import { executeOps, type ExecCtx } from '../src/ops/execute';
import type { Op } from '../src/ops/schema';
import { getNote, snapshot } from '../src/read';
import { getRevision, listRevisions, REVISIONS_LISTED } from '../src/revisions';
import { closePools, newAccount, pools } from './fixtures';

afterAll(closePools);

const dmp = new diff_match_patch();
const patch = (from: string, to: string) => dmp.patch_toText(dmp.patch_make(from, to));

async function ok(ctx: ExecCtx, ...ops: Op[]): Promise<void> {
  const outcomes = await executeOps(ctx, ops.map((op) => ({ opId: newId(), op })), pools().app);
  for (const o of outcomes) if (o.status !== 'applied') throw new Error(`expected applied, got ${JSON.stringify(o)}`);
}

/** A person with an idea of their own, and an agent of theirs (a personal token, so its actor is not the person's). */
async function personAndAgent() {
  const a = await newAccount();
  const { app } = pools();
  const lane = (await snapshot(a.workspaceId, app)).lanes[0]!.id;
  const { token } = await createApiToken(a.userId, { name: 'Scribe', readOnly: false }, app);
  const agent: ExecCtx = { workspaceId: a.workspaceId, actorId: (await principalFromToken(token, app))!.actorId, actorKind: 'token' };
  const id = newId();
  await ok(a.ctx, { type: 'note.create', id, laneId: lane, title: 'Plan', body: 'My own words.' });
  return { a, agent, id, lane };
}

const notFound = { code: 'not_found' };

describe('earlier versions of an idea', () => {
  it('keeps the text from before an agent wrote, names who wrote it and who replaced it, and restoring it saves the agent’s text in turn', async () => {
    const { app } = pools();
    const { a, agent, id } = await personAndAgent();
    await ok(a.ctx, { type: 'note.update', id, tagsAdd: ['draft'] });

    // An idea the person alone wrote, within the window, has no earlier version.
    expect(await listRevisions(a.workspaceId, id, app)).toEqual({ revisions: [], more: false });

    await ok(agent, { type: 'note.update', id, title: 'Plan, tidied', replaceText: { old: 'My own words.', new: 'The agent’s words.' } });
    const { revisions, more } = await listRevisions(a.workspaceId, id, app);
    expect(more).toBe(false);
    expect(revisions).toHaveLength(1);
    const before = revisions[0]!;
    expect(before).toMatchObject({ title: 'Plan', excerpt: 'My own words.', bodyLength: 'My own words.'.length });
    expect(before.author).toMatchObject({ kind: 'user' });
    expect(before.replacedBy).toEqual({ kind: 'token', label: 'Scribe' });

    const whole = await getRevision(a.workspaceId, id, before.version, app);
    expect(whole).toMatchObject({ version: before.version, title: 'Plan', body: 'My own words.', tags: ['draft'], replacedBy: { kind: 'token', label: 'Scribe' } });

    // Restoring is an ordinary edit by the person (the editor's patch, the title, the tags):
    // the server saves the agent's text as a version by itself, so nothing is lost.
    const now = (await getNote(a.workspaceId, id, app)).note;
    await ok(a.ctx, { type: 'note.update', id, baseVersion: now.version, bodyPatch: patch(now.body!, whole.body) }, { type: 'note.update', id, title: whole.title });
    expect((await getNote(a.workspaceId, id, app)).note).toMatchObject({ title: 'Plan', body: 'My own words.' });
    const after = (await listRevisions(a.workspaceId, id, app)).revisions;
    expect(after.map((r) => r.version)).toEqual([now.version, before.version]);
    expect(after[0]).toMatchObject({ title: 'Plan, tidied', excerpt: 'The agent’s words.', author: { kind: 'token', label: 'Scribe' }, replacedBy: { kind: 'user' } });
    expect(after[1]!.replacedBy).toEqual({ kind: 'token', label: 'Scribe' });
  });

  it(`lists the newest first, at most ${REVISIONS_LISTED}, and says there are more`, async () => {
    const { app } = pools();
    const { a, agent, id } = await personAndAgent();
    // Every agent write saves the text it replaces.
    await ok(agent, ...Array.from({ length: REVISIONS_LISTED + 2 }, (_, i): Op => ({ type: 'note.update', id, appendText: ` ${i}` })));
    const { revisions, more } = await listRevisions(a.workspaceId, id, app);
    expect(more).toBe(true);
    expect(revisions).toHaveLength(REVISIONS_LISTED);
    const versions = revisions.map((r) => r.version);
    expect(versions).toEqual([...versions].sort((x, y) => y - x));
    const current = (await getNote(a.workspaceId, id, app)).note;
    expect(versions[0]).toBe(current.version - 1);
    // The oldest ones are past the cap, and still there to read.
    expect((await getRevision(a.workspaceId, id, 1, app)).body).toBe('My own words.');
  });

  it('answers not_found for an idea of another workspace, as for one that does not exist', async () => {
    const { app } = pools();
    const { a, agent, id } = await personAndAgent();
    await ok(agent, { type: 'note.update', id, appendText: ' more' });
    const version = (await listRevisions(a.workspaceId, id, app)).revisions[0]!.version;
    const b = await newAccount();
    await expect(listRevisions(b.workspaceId, id, app)).rejects.toMatchObject(notFound);
    await expect(getRevision(b.workspaceId, id, version, app)).rejects.toMatchObject(notFound);
    await expect(listRevisions(a.workspaceId, newId(), app)).rejects.toMatchObject(notFound);
  });

  it('answers not_found for an idea in the trash, and for a version never saved', async () => {
    const { app } = pools();
    const { a, agent, id } = await personAndAgent();
    await ok(agent, { type: 'note.update', id, appendText: ' more' });
    const version = (await listRevisions(a.workspaceId, id, app)).revisions[0]!.version;
    await expect(getRevision(a.workspaceId, id, version + 5, app)).rejects.toMatchObject(notFound);
    await ok(a.ctx, { type: 'note.delete', id });
    await expect(listRevisions(a.workspaceId, id, app)).rejects.toMatchObject(notFound);
    await expect(getRevision(a.workspaceId, id, version, app)).rejects.toMatchObject(notFound);
    // Back from the trash, its history is there again.
    await ok(a.ctx, { type: 'note.restore', id });
    expect((await getRevision(a.workspaceId, id, version, app)).body).toBe('My own words.');
  });
});
