import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApiToken, principalFromGrant, principalFromToken, recordConnection, revokeApiToken, revokeConnection } from '../src/agents';
import { createDb, sql, type Db } from '../src/db';
import { newId } from '../src/ids';
import { firstSteps, funnelOverview, isSignupRef, noteAgentWrite, noteFirstChange, recordSignupRef, touchSeen } from '../src/milestones';
import { closePools, newAccount, pools, testDb } from './fixtures';
import { createTestDatabase, dropTestDatabase, type TestDatabase } from './harness';

const today = () => new Date().toISOString().slice(0, 10);

describe('signup labels', () => {
  it('are short slugs, never a URL', () => {
    for (const ok of ['hero', 'a', 'pricing-2', 'x_y', '0', 'a'.repeat(32)]) expect(isSignupRef(ok), ok).toBe(true);
    for (const bad of ['', 'Hero', '-hero', '_x', 'a'.repeat(33), 'https://example.test', 'a b', 'é', 'hero\n', ['hero'], null, 7]) expect(isSignupRef(bad), String(bad)).toBe(false);
  });
});

describe.skipIf(!testDb)('milestones', () => {
  afterAll(closePools);

  const userRow = (id: string) => pools().jobs.selectFrom('users').select(['first_change_at', 'last_seen_on', 'signup_ref']).where('id', '=', id).executeTakeFirstOrThrow();

  it('dates the first change once, and only once', async () => {
    const { app, jobs } = pools();
    const { userId } = await newAccount();
    expect((await userRow(userId)).first_change_at).toBeNull();
    await noteFirstChange(userId, app);
    const first = (await userRow(userId)).first_change_at;
    expect(first).toBeInstanceOf(Date);
    await noteFirstChange(userId, app);
    expect((await userRow(userId)).first_change_at).toEqual(first);

    // The UPDATE itself leaves a date alone (a process that did not remember the person).
    const other = await newAccount();
    const past = new Date('2026-10-01T10:00:00Z');
    await jobs.updateTable('users').set({ first_change_at: past }).where('id', '=', other.userId).execute();
    await noteFirstChange(other.userId, app);
    expect((await userRow(other.userId)).first_change_at).toEqual(past);

    // Once marked, the process does not write again: no write per request.
    await jobs.updateTable('users').set({ first_change_at: null }).where('id', '=', userId).execute();
    await noteFirstChange(userId, app);
    expect((await userRow(userId)).first_change_at).toBeNull();
  });

  it('keeps the last UTC day the app was opened, moving only forward, once a day per process', async () => {
    const { app, jobs } = pools();
    const { userId } = await newAccount();
    await touchSeen(userId, app);
    expect((await userRow(userId)).last_seen_on).toBe(today());

    const before = await newAccount();
    await jobs.updateTable('users').set({ last_seen_on: '2026-10-01' }).where('id', '=', before.userId).execute();
    await touchSeen(before.userId, app);
    expect((await userRow(before.userId)).last_seen_on).toBe(today());

    // A server whose clock ran ahead already wrote tomorrow: it stays.
    const ahead = await newAccount();
    await jobs.updateTable('users').set({ last_seen_on: '2999-01-01' }).where('id', '=', ahead.userId).execute();
    await touchSeen(ahead.userId, app);
    expect((await userRow(ahead.userId)).last_seen_on).toBe('2999-01-01');

    // Seen today already: the second call writes nothing.
    await jobs.updateTable('users').set({ last_seen_on: '2026-10-01' }).where('id', '=', userId).execute();
    await touchSeen(userId, app);
    expect((await userRow(userId)).last_seen_on).toBe('2026-10-01');
  });

  it('takes the signup label once, from a new account only, and ignores anything that is not a label', async () => {
    const { app, jobs } = pools();
    const fresh = await newAccount();
    for (const bad of ['Hero', 'https://example.test/?ref=hero', '', '-x', 'a'.repeat(33)]) await recordSignupRef(fresh.userId, bad, app);
    expect((await userRow(fresh.userId)).signup_ref).toBeNull();
    await recordSignupRef(fresh.userId, 'hero', app);
    expect((await userRow(fresh.userId)).signup_ref).toBe('hero');
    await recordSignupRef(fresh.userId, 'pricing', app);
    expect((await userRow(fresh.userId)).signup_ref).toBe('hero');

    // An account older than half an hour that follows a marked link keeps no label.
    const old = await newAccount();
    await sql`UPDATE users SET created_at = now() - interval '31 minutes' WHERE id = ${old.userId}`.execute(jobs);
    await recordSignupRef(old.userId, 'hero', app);
    expect((await userRow(old.userId)).signup_ref).toBeNull();
  });

  it('dates the first write of a connection and of a token, once', async () => {
    const { app, jobs } = pools();
    const { userId } = await newAccount();
    const { connectionId } = await recordConnection({ userId, clientId: 'dcr_m', grantId: `grant-${newId()}`, clientName: 'Claude', redirectHost: 'claude.ai', scopes: ['notes:read', 'notes:write'], readOnly: false }, app);
    const { token } = await createApiToken(userId, { name: 'cli', readOnly: false }, app);
    const tokenPrincipal = (await principalFromToken(token, app))!;
    const written = async () => ({
      connection: (await jobs.selectFrom('agent_connections').select('first_write_at').where('id', '=', connectionId).executeTakeFirstOrThrow()).first_write_at,
      token: (await jobs.selectFrom('api_tokens').select('first_write_at').where('id', '=', tokenPrincipal.id).executeTakeFirstOrThrow()).first_write_at,
    });
    expect(await written()).toEqual({ connection: null, token: null });

    await noteAgentWrite({ kind: 'agent', id: connectionId }, app);
    const once = await written();
    expect(once.connection).toBeInstanceOf(Date);
    expect(once.token).toBeNull();
    await noteAgentWrite(tokenPrincipal, app);
    const both = await written();
    expect(both.token).toBeInstanceOf(Date);
    expect(both.connection).toEqual(once.connection);

    // The UPDATE leaves a date alone, and a marked connection is not written again.
    const past = new Date('2026-10-01T10:00:00Z');
    await jobs.updateTable('api_tokens').set({ first_write_at: past }).where('id', '=', tokenPrincipal.id).execute();
    await jobs.updateTable('agent_connections').set({ first_write_at: past }).where('id', '=', connectionId).execute();
    await noteAgentWrite(tokenPrincipal, app);
    await noteAgentWrite({ kind: 'agent', id: connectionId }, app);
    expect(await written()).toEqual({ connection: past, token: past });
  });

  it('tells one account whether an agent is at hand and whether one wrote', async () => {
    const { app, jobs } = pools();
    const connect = (userId: string) => recordConnection({ userId, clientId: 'dcr_f', grantId: `grant-${newId()}`, clientName: 'Claude', redirectHost: 'claude.ai', scopes: ['notes:read', 'notes:write'], readOnly: false }, app);
    const nothing = { connected: false, agentWrote: false };

    // No agent at all.
    const none = await newAccount();
    expect(await firstSteps(none.userId, app)).toEqual(nothing);

    // Consent given, but the client never came back to use it: not connected.
    const consent = await newAccount();
    const grantId = `grant-${newId()}`;
    const { connectionId } = await recordConnection({ userId: consent.userId, clientId: 'dcr_f', grantId, clientName: 'Claude', redirectHost: 'claude.ai', scopes: ['notes:read', 'notes:write'], readOnly: false }, app);
    expect(await firstSteps(consent.userId, app)).toEqual(nothing);
    // Its first call to /mcp dates last_used_at: now it is.
    await principalFromGrant(grantId, consent.userId, app);
    expect(await firstSteps(consent.userId, app)).toEqual({ connected: true, agentWrote: false });
    // Its first write.
    await noteAgentWrite({ kind: 'agent', id: connectionId }, app);
    expect(await firstSteps(consent.userId, app)).toEqual({ connected: true, agentWrote: true });
    // Revoked: no agent at hand any more, but it did write.
    await revokeConnection(consent.userId, connectionId, app);
    expect(await firstSteps(consent.userId, app)).toEqual({ connected: false, agentWrote: true });

    // A personal token counts from the moment it exists; revoked or expired, it does not.
    const withToken = await newAccount();
    const { info } = await createApiToken(withToken.userId, { name: 'cli', readOnly: false }, app);
    expect(await firstSteps(withToken.userId, app)).toEqual({ connected: true, agentWrote: false });
    await jobs.updateTable('api_tokens').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', info.id).execute();
    expect(await firstSteps(withToken.userId, app)).toEqual(nothing);
    await jobs.updateTable('api_tokens').set({ expires_at: null, first_write_at: new Date() }).where('id', '=', info.id).execute();
    expect(await firstSteps(withToken.userId, app)).toEqual({ connected: true, agentWrote: true });
    await revokeApiToken(withToken.userId, info.id, app);
    expect(await firstSteps(withToken.userId, app)).toEqual({ connected: false, agentWrote: true });

    // A used connection that was revoked, next to a consent-only one: nothing at hand.
    const both = await newAccount();
    const used = await connect(both.userId);
    await jobs.updateTable('agent_connections').set({ last_used_at: new Date() }).where('id', '=', used.connectionId).execute();
    await revokeConnection(both.userId, used.connectionId, app);
    await connect(both.userId);
    expect(await firstSteps(both.userId, app)).toEqual(nothing);

    // Only that account's: someone else's agent says nothing about it.
    expect(await firstSteps(none.userId, app)).toEqual(nothing);
    // An id that is not an id never reaches the database.
    expect(await firstSteps('not-an-id', app)).toEqual(nothing);
  });

  it('never throws: a database that cannot be reached is one JSON line in the log', async () => {
    const down = createDb('postgres://noergo_app@127.0.0.1:1/nothing', 1);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const id = newId();
      await expect(noteFirstChange(id, down)).resolves.toBeUndefined();
      await expect(touchSeen(id, down)).resolves.toBeUndefined();
      await expect(recordSignupRef(id, 'hero', down)).resolves.toBeUndefined();
      await expect(noteAgentWrite({ kind: 'token', id }, down)).resolves.toBeUndefined();
      await expect(firstSteps(id, down)).resolves.toEqual({ connected: false, agentWrote: false });
      const lines = log.mock.calls.map((c) => JSON.parse(String(c[0])) as { milestone: string; error: string });
      expect(lines.map((l) => l.milestone)).toEqual(['first_change', 'seen', 'signup_ref', 'agent_write', 'first_steps']);
      expect(lines.every((l) => !l.error.includes(id))).toBe(true);
    } finally {
      log.mockRestore();
      await down.destroy();
    }
    // Ids that are not ids never reach the database.
    await expect(noteFirstChange('not-an-id', pools().app)).resolves.toBeUndefined();
  });
});

describe.skipIf(!testDb)('the funnel', () => {
  // A database of its own: the counts are of every account in it.
  let fresh: TestDatabase;
  let db: Db;
  afterAll(async () => {
    await db?.destroy();
    if (fresh) await dropTestDatabase(fresh);
  });

  const env = { NOERGO_ADMIN_EMAILS: 'admin@example.test' };
  // A Wednesday; its UTC week starts on Monday 2026-12-07.
  const now = new Date('2026-12-09T12:00:00Z');

  it('counts each step in plain numbers, by period, label and agent client, for an administrator only', async () => {
    fresh = await createTestDatabase();
    const jobs = createDb(fresh.jobsUrl, 2);
    db = createDb(fresh.appUrl, 2);
    try {
      const account = async (email: string, values: { created_at: string; signup_ref?: string; first_change_at?: string; last_seen_on?: string; role?: 'admin'; blocked_at?: string; deleted_at?: string }) => {
        const u = await jobs.insertInto('users').values({ email, ...values }).returning('id').executeTakeFirstOrThrow();
        const w = await jobs.insertInto('workspaces').values({ owner_id: u.id, storage_quota_bytes: null }).returning('id').executeTakeFirstOrThrow();
        return { id: u.id, ws: w.id };
      };
      const connection = (a: { id: string; ws: string }, client_name: string, wrote: boolean, revoked = false) =>
        jobs
          .insertInto('agent_connections')
          .values({ user_id: a.id, workspace_id: a.ws, client_id: 'dcr', grant_id: newId(), client_name, first_write_at: wrote ? '2026-12-08T13:00:00Z' : null, revoked_at: revoked ? '2026-12-08T14:00:00Z' : null })
          .execute();
      const token = (a: { id: string; ws: string }, wrote: boolean) =>
        jobs.insertInto('api_tokens').values({ user_id: a.id, workspace_id: a.ws, name: 'cli', prefix: 'nrg_x', token_hash: Buffer.from(newId()), first_write_at: wrote ? '2026-12-08T13:00:00Z' : null }).execute();

      const admin = await account('admin@example.test', { created_at: '2026-10-01T09:00:00Z', role: 'admin', first_change_at: '2026-10-01T10:00:00Z', last_seen_on: '2026-10-05' });
      // Changed, seen only on the day it was created; one Claude that wrote, one that did not.
      const a = await account('a@example.test', { created_at: '2026-12-08T10:00:00Z', signup_ref: 'hero', first_change_at: '2026-12-08T10:05:00Z', last_seen_on: '2026-12-08' });
      await connection(a, 'Claude', true);
      await connection(a, 'Claude', false);
      // Created at 23:30 UTC, back the next UTC day; connected ChatGPT and a token, neither wrote.
      const b = await account('b@example.test', { created_at: '2026-12-01T23:30:00Z', signup_ref: 'hero', last_seen_on: '2026-12-02' });
      await connection(b, 'ChatGPT', false);
      await token(b, false);
      // No label; its Claude wrote and was revoked since: still counts.
      const c = await account('c@example.test', { created_at: '2026-11-20T08:00:00Z', first_change_at: '2026-11-21T08:00:00Z' });
      await connection(c, 'Claude', true, true);
      // Before the twelve weeks and the thirty days.
      await account('d@example.test', { created_at: '2026-08-01T08:00:00Z', signup_ref: 'blog' });
      // Left out everywhere, with their agents.
      const blocked = await account('blocked@example.test', { created_at: '2026-12-08T10:00:00Z', signup_ref: 'hero', first_change_at: '2026-12-08T10:05:00Z', blocked_at: '2026-12-08T12:00:00Z' });
      await connection(blocked, 'Claude', true);
      await token(blocked, true);
      await account('gone@example.test', { created_at: '2026-12-08T10:00:00Z', signup_ref: 'hero', deleted_at: '2026-12-08T12:00:00Z' });

      const o = await funnelOverview(admin.id, { now, env }, db);
      const zero = { accounts: 0, changed: 0, cameBack: 0, connected: 0, agentWrote: 0 };
      expect(o.at).toBe(now.toISOString());
      expect(o.total).toEqual({ accounts: 5, changed: 3, cameBack: 2, connected: 3, agentWrote: 2 });
      expect(o.last30Days).toEqual({ accounts: 3, changed: 2, cameBack: 1, connected: 3, agentWrote: 2 });
      expect(o.weeks.map((w) => w.week)).toEqual(['2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
      const week = Object.fromEntries(o.weeks.map(({ week, ...counts }) => [week, counts]));
      expect(week).toMatchObject({
        '2026-09-21': zero,
        '2026-09-28': { accounts: 1, changed: 1, cameBack: 1, connected: 0, agentWrote: 0 },
        '2026-11-16': { accounts: 1, changed: 1, cameBack: 0, connected: 1, agentWrote: 1 },
        '2026-11-23': zero,
        '2026-11-30': { accounts: 1, changed: 0, cameBack: 1, connected: 1, agentWrote: 0 },
        '2026-12-07': { accounts: 1, changed: 1, cameBack: 0, connected: 1, agentWrote: 1 },
      });
      expect(o.byRef).toEqual([
        { ref: null, accounts: 2, changed: 2, cameBack: 1, connected: 1, agentWrote: 1 },
        { ref: 'hero', accounts: 2, changed: 1, cameBack: 1, connected: 2, agentWrote: 1 },
        { ref: 'blog', ...zero, accounts: 1 },
      ]);
      expect(o.byClient).toEqual([
        { kind: 'oauth', client: 'Claude', connections: 3, accounts: 2, wrote: 2, accountsWrote: 2 },
        { kind: 'oauth', client: 'ChatGPT', connections: 1, accounts: 1, wrote: 0, accountsWrote: 0 },
        { kind: 'token', client: '', connections: 1, accounts: 1, wrote: 0, accountsWrote: 0 },
      ]);
      // Numbers only: no e-mail, name or id.
      const text = JSON.stringify(o);
      expect(text).not.toContain('@');
      for (const id of [admin.id, a.id, b.id, c.id]) expect(text).not.toContain(id);

      // Anyone else is refused, and so is an administrator taken off the list.
      await expect(funnelOverview(a.id, { now, env }, db)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(funnelOverview(admin.id, { now, env: {} }, db)).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await jobs.destroy();
    }
  });
});
