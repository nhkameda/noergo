import { executeOps, newId, recordConnection, snapshot } from '@noergo/core';
import { sql } from '@noergo/core/db';
import { afterAll, describe, expect, it } from 'vitest';
import { closePools, newAccount, pools, testDb } from '../../../packages/core/test/fixtures';
import type {} from '../../../packages/core/test/global-setup';
import { JOBS } from '../src/jobs';

const job = (name: string) => JOBS.find((j) => j.name === name)!;
const epoch = (hoursAgo: number) => Math.floor(Date.now() / 1000) - hoursAgo * 3600;

async function payloads(): Promise<string[]> {
  const rows = await pools().jobs.selectFrom('oidc_payloads').select(['type', 'id']).execute();
  return rows.map((r) => `${r.type}:${r.id}`).sort();
}

describe.skipIf(!testDb)('retention', () => {
  afterAll(closePools);

  it('drops expired OAuth state and clients that never became a connection, keeps the rest', async () => {
    const { jobs, app } = pools();
    const acct = await newAccount();
    await jobs.deleteFrom('oidc_payloads').execute();
    const client = (id: string, hoursAgo: number) => ({ id, type: 'Client', payload: JSON.stringify({ client_id: id, client_id_issued_at: epoch(hoursAgo) }) });
    await jobs
      .insertInto('oidc_payloads')
      .values([
        { id: 'old-token', type: 'AccessToken', payload: '{}', expires_at: new Date(Date.now() - 2 * 3600_000) },
        { id: 'live-token', type: 'AccessToken', payload: '{}', expires_at: new Date(Date.now() + 3600_000) },
        client('dcr_unused', 25),
        { id: 'rat-unused', type: 'RegistrationAccessToken', payload: JSON.stringify({ clientId: 'dcr_unused' }) },
        client('dcr_connected', 25),
        client('dcr_new', 1),
        client('https://chatgpt.com/oauth/client.json', 25),
      ])
      .execute();
    await recordConnection({ userId: acct.userId, clientId: 'dcr_connected', grantId: `g-${acct.userId}`, clientName: 'Grok', redirectHost: 'grok.com', scopes: ['notes:read'], readOnly: true }, app);

    expect(await job('oauth-expired').run(jobs)).toBe(1);
    expect(await job('oauth-unused-clients').run(jobs)).toBe(1);
    expect(await payloads()).toEqual(['AccessToken:live-token', 'Client:dcr_connected', 'Client:dcr_new', 'Client:https://chatgpt.com/oauth/client.json']);
  });

  it('empties the trash after 30 days, once', async () => {
    const { jobs, app } = pools();
    const acct = await newAccount();
    const lane = (await snapshot(acct.workspaceId, app)).lanes[0]!;
    const [old, young] = [newId(), newId()];
    const ops = [
      { type: 'note.create', id: old, laneId: lane.id, title: 'old' },
      { type: 'note.create', id: young, laneId: lane.id, title: 'young' },
      { type: 'note.delete', id: old },
      { type: 'note.delete', id: young },
    ] as const;
    for (const o of await executeOps(acct.ctx, ops.map((op) => ({ opId: newId(), op })), app)) expect(o.status).toBe('applied');
    await jobs.updateTable('notes').set({ deleted_at: sql`now() - interval '31 days'` }).where('id', '=', old).execute();
    const count = async () => (await jobs.selectFrom('workspaces').select('note_count').where('id', '=', acct.workspaceId).executeTakeFirstOrThrow()).note_count;
    const before = await count();

    // As the worker runs it: on one connection, which holds the job's advisory lock.
    const run = () => jobs.connection().execute((conn) => job('trash').run(conn));
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    const left = (await jobs.selectFrom('notes').select('id').where('workspace_id', '=', acct.workspaceId).where('id', 'in', [old, young]).execute()).map((r) => r.id);
    expect(left).toEqual([young]);
    expect(await count()).toBe(before - 1);
  });

  it('keeps an op’s receipt for 30 days, while a browser may still resend the op', async () => {
    const { jobs } = pools();
    const acct = await newAccount();
    const receipt = (opId: string, daysAgo: number) => ({ workspace_id: acct.workspaceId, op_id: opId, result: '{}', created_at: sql<Date>`now() - make_interval(days => ${daysAgo})` });
    const [old, month, days] = [newId(), newId(), newId()];
    await jobs
      .insertInto('op_receipts')
      .values([receipt(old, 31), receipt(month, 29), receipt(days, 3)])
      .execute();

    expect(await job('op-receipts').run(jobs)).toBeGreaterThanOrEqual(1);
    const left = (await jobs.selectFrom('op_receipts').select('op_id').where('workspace_id', '=', acct.workspaceId).execute()).map((r) => r.op_id).sort();
    expect(left).toEqual([month, days].sort());
  });

  it('keeps the security log and what is on screen only as long as they are any use', async () => {
    const { jobs } = pools();
    const acct = await newAccount();
    await jobs
      .insertInto('security_events')
      .values([
        { key: `old-${acct.userId}`, kind: 'mcp_bearer_refused', last_at: sql`now() - interval '91 days'` },
        { key: `new-${acct.userId}`, kind: 'mcp_bearer_refused' },
      ])
      .execute();
    await jobs.insertInto('user_focus').values({ workspace_id: acct.workspaceId, user_id: acct.userId, view: 'map', at: sql`now() - interval '2 days'` }).execute();

    await job('security-events').run(jobs);
    await job('user-focus').run(jobs);
    const keys = (await jobs.selectFrom('security_events').select('key').where('key', 'like', `%${acct.userId}`).execute()).map((r) => r.key);
    expect(keys).toEqual([`new-${acct.userId}`]);
    expect(await jobs.selectFrom('user_focus').select('user_id').where('user_id', '=', acct.userId).execute()).toEqual([]);
  });
});
