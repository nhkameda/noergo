import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { googleIdentity, signInFederated } from '../src/identity';
import { newId } from '../src/ids';
import { createTestDatabase, dropTestDatabase, migrateTestDatabase, type TestDatabase } from './harness';
import { testDb } from './fixtures';

/** Data migrations, run against rows written in the schema before them. */
describe.skipIf(!testDb)('migrations', () => {
  const made: TestDatabase[] = [];
  afterAll(async () => {
    for (const db of made) await dropTestDatabase(db);
  });

  async function query<T extends pg.QueryResultRow>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      return (await c.query<T>(text, values)).rows;
    } finally {
      await c.end();
    }
  }

  it('hands the workspaces that existed before 0006 the instance quota, past row-level security', async () => {
    const db = await createTestDatabase('0005');
    made.push(db);
    // The worker's role bypasses row-level security, so these rows exist whatever the policy.
    const [u] = await query<{ id: string }>(db.jobsUrl, `INSERT INTO users (email) VALUES ('before@example.test') RETURNING id`);
    await query(db.jobsUrl, `INSERT INTO workspaces (owner_id, storage_quota_bytes) VALUES ($1, 262144000), ($1, 1048576)`, [u!.id]);

    await migrateTestDatabase(db);

    const rows = await query<{ storage_quota_bytes: unknown }>(db.jobsUrl, 'SELECT storage_quota_bytes FROM workspaces');
    expect(rows).toEqual([{ storage_quota_bytes: null }, { storage_quota_bytes: null }]);
    // And the policy is back in force for the owner.
    const [t] = await query<{ relforcerowsecurity: boolean }>(db.jobsUrl, `SELECT relforcerowsecurity FROM pg_class WHERE oid = 'workspaces'::regclass`);
    expect(t!.relforcerowsecurity).toBe(true);
  });

  it('leaves the mind maps someone arranged before 0010 free, past row-level security, and lays out the rest', async () => {
    const db = await createTestDatabase('0009');
    made.push(db);
    const [u] = await query<{ id: string }>(db.jobsUrl, `INSERT INTO users (email) VALUES ('maps@example.test') RETURNING id`);
    const [w] = await query<{ id: string }>(db.jobsUrl, `INSERT INTO workspaces (owner_id) VALUES ($1) RETURNING id`, [u!.id]);
    const [b] = await query<{ id: string }>(db.jobsUrl, `INSERT INTO boards (workspace_id, title, position) VALUES ($1, 'b', 'a0') RETURNING id`, [w!.id]);
    // Arranged: an idea with its spot. Centre moved only, or a spot kept for an idea in the trash: never arranged.
    const lanes = await query<{ id: string; title: string }>(db.jobsUrl, `INSERT INTO lanes (workspace_id, board_id, title, position) VALUES ($1, $2, 'arranged', 'a0'), ($1, $2, 'centre', 'a1'), ($1, $2, 'trashed', 'a2'), ($1, $2, 'untouched', 'a3') RETURNING id, title`, [w!.id, b!.id]);
    const lane = Object.fromEntries(lanes.map((l) => [l.title, l.id]));
    const notes = await query<{ id: string; lane_id: string }>(db.jobsUrl, `INSERT INTO notes (workspace_id, lane_id, position, title, deleted_at) VALUES ($1, $2, 'a0', 'kept', NULL), ($1, $3, 'a0', 'gone', now()), ($1, $4, 'a0', 'plain', NULL) RETURNING id, lane_id`, [w!.id, lane.arranged, lane.trashed, lane.untouched]);
    const spot = `INSERT INTO node_layouts (workspace_id, view_kind, view_id, node_kind, node_id, x, y) VALUES ($1, 'lane_map', $2, $3, $4, 10, 20)`;
    await query(db.jobsUrl, spot, [w!.id, lane.arranged, 'note', notes.find((n) => n.lane_id === lane.arranged)!.id]);
    await query(db.jobsUrl, spot, [w!.id, lane.centre, 'lane', lane.centre]);
    await query(db.jobsUrl, spot, [w!.id, lane.trashed, 'note', notes.find((n) => n.lane_id === lane.trashed)!.id]);

    await migrateTestDatabase(db);

    const rows = await query<{ title: string; map_layout: string }>(db.jobsUrl, 'SELECT title, map_layout FROM lanes ORDER BY position');
    expect(rows).toEqual([
      { title: 'arranged', map_layout: 'free' },
      { title: 'centre', map_layout: 'balanced' },
      { title: 'trashed', map_layout: 'balanced' },
      { title: 'untouched', map_layout: 'balanced' },
    ]);
    const forced = await query<{ relname: string; relforcerowsecurity: boolean }>(db.jobsUrl, `SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('lanes', 'notes', 'node_layouts') ORDER BY relname`);
    expect(forced.every((t) => t.relforcerowsecurity)).toBe(true);
    expect(forced).toHaveLength(3);
  });

  it('dates the milestones of the accounts from before 0013 from the change log, past row-level security', async () => {
    const db = await createTestDatabase('0012');
    made.push(db);
    const one = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => (await query<T>(db.jobsUrl, text, values))[0]!;
    /** An account with its workspace, its own actor and the system's, as sign-in leaves them. */
    const account = async (email: string) => {
      const u = await one<{ id: string }>(`INSERT INTO users (email, created_at) VALUES ($1, '2026-10-20T12:00:00Z') RETURNING id`, [email]);
      const w = await one<{ id: string }>(`INSERT INTO workspaces (owner_id) VALUES ($1) RETURNING id`, [u.id]);
      const me = await one<{ id: string }>(`INSERT INTO actors (workspace_id, kind, user_id) VALUES ($1, 'user', $2) RETURNING id`, [w.id, u.id]);
      const system = await one<{ id: string }>(`INSERT INTO actors (workspace_id, kind) VALUES ($1, 'system') RETURNING id`, [w.id]);
      return { id: u.id, ws: w.id, actor: me.id, system: system.id };
    };
    let seq = 0;
    const change = (ws: string, actor: string, at: string) =>
      query(db.jobsUrl, `INSERT INTO changes (workspace_id, seq, actor_id, op, entity_kind, entity_id, effects, created_at) VALUES ($1, $2, $3, 'note.update', 'note', gen_random_uuid(), '[]', $4)`, [ws, ++seq, actor, at]);
    const login = (userId: string, at: string | null) =>
      query(db.jobsUrl, `INSERT INTO accounts (user_id, provider, provider_account_id, last_login_at) VALUES ($1, 'google', gen_random_uuid()::text, $2)`, [userId, at]);

    // Changed things on two days, signed in last on a third.
    const busy = await account('busy@example.test');
    await change(busy.ws, busy.system, '2026-10-20T11:00:00Z'); // the system (a seed): not the person
    await change(busy.ws, busy.actor, '2026-10-21T09:00:00Z');
    await change(busy.ws, busy.actor, '2026-10-25T23:30:00Z');
    await login(busy.id, '2026-10-23T08:00:00Z');
    // Signed in, changed nothing.
    const idle = await account('idle@example.test');
    await login(idle.id, '2026-11-02T15:00:00Z');
    // Never signed in through accounts, changed nothing: nothing to date.
    const silent = await account('silent@example.test');
    // Changed only someone else's board, through a shared link: not their own first change.
    const visitor = await account('visitor@example.test');
    const asVisitor = await one<{ id: string }>(`INSERT INTO actors (workspace_id, kind, user_id) VALUES ($1, 'user', $2) RETURNING id`, [busy.ws, visitor.id]);
    await change(busy.ws, asVisitor.id, '2026-10-22T10:00:00Z');
    await login(visitor.id, '2026-10-22T09:00:00Z');

    // A connection whose agent wrote, one that only read, and a token that wrote.
    const connection = (grant: string) =>
      one<{ id: string }>(`INSERT INTO agent_connections (user_id, workspace_id, client_id, grant_id, client_name) VALUES ($1, $2, 'dcr', $3, 'Claude') RETURNING id`, [busy.id, busy.ws, grant]);
    const writer = await connection('grant-writer');
    const reader = await connection('grant-reader');
    const token = await one<{ id: string }>(`INSERT INTO api_tokens (user_id, workspace_id, name, prefix, token_hash) VALUES ($1, $2, 'cli', 'nrg_x', '\\x00') RETURNING id`, [idle.id, idle.ws]);
    const writerActor = await one<{ id: string }>(`INSERT INTO actors (workspace_id, kind, connection_id) VALUES ($1, 'agent', $2) RETURNING id`, [busy.ws, writer.id]);
    await one(`INSERT INTO actors (workspace_id, kind, connection_id) VALUES ($1, 'agent', $2) RETURNING id`, [busy.ws, reader.id]);
    const tokenActor = await one<{ id: string }>(`INSERT INTO actors (workspace_id, kind, token_id) VALUES ($1, 'token', $2) RETURNING id`, [idle.ws, token.id]);
    await change(busy.ws, writerActor.id, '2026-10-24T10:00:00Z');
    await change(busy.ws, writerActor.id, '2026-10-22T10:00:00Z');
    await change(idle.ws, tokenActor.id, '2026-11-01T10:00:00Z');

    await migrateTestDatabase(db);

    const users = await query<{ email: string; first_change_at: Date | null; last_seen_on: string | null; signup_ref: string | null }>(
      db.jobsUrl,
      `SELECT email, first_change_at, last_seen_on::text, signup_ref FROM users ORDER BY email`,
    );
    expect(users).toEqual([
      { email: 'busy@example.test', first_change_at: new Date('2026-10-21T09:00:00Z'), last_seen_on: '2026-10-25', signup_ref: null },
      { email: 'idle@example.test', first_change_at: null, last_seen_on: '2026-11-02', signup_ref: null },
      { email: 'silent@example.test', first_change_at: null, last_seen_on: null, signup_ref: null },
      { email: 'visitor@example.test', first_change_at: null, last_seen_on: '2026-10-22', signup_ref: null },
    ]);
    const connections = await query<{ grant_id: string; first_write_at: Date | null }>(db.jobsUrl, `SELECT grant_id, first_write_at FROM agent_connections ORDER BY grant_id`);
    expect(connections).toEqual([
      { grant_id: 'grant-reader', first_write_at: null },
      { grant_id: 'grant-writer', first_write_at: new Date('2026-10-22T10:00:00Z') },
    ]);
    expect(await one(`SELECT first_write_at FROM api_tokens WHERE id = $1`, [token.id])).toEqual({ first_write_at: new Date('2026-11-01T10:00:00Z') });

    const forced = await query<{ relname: string; relforcerowsecurity: boolean }>(db.jobsUrl, `SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('changes', 'actors', 'workspaces') ORDER BY relname`);
    expect(forced).toEqual([
      { relname: 'actors', relforcerowsecurity: true },
      { relname: 'changes', relforcerowsecurity: true },
      { relname: 'workspaces', relforcerowsecurity: true },
    ]);
    // A label is a short slug, never a URL.
    await expect(query(db.jobsUrl, `UPDATE users SET signup_ref = 'https://example.test/' WHERE id = $1`, [silent.id])).rejects.toThrow(/check constraint/);
    await query(db.jobsUrl, `UPDATE users SET signup_ref = 'hero' WHERE id = $1`, [silent.id]);
  });

  it('leaves the accounts from before 0015 unproved until their Gmail or Workspace sign-in comes back', async () => {
    const db = await createTestDatabase('0014');
    made.push(db);
    const email = `${newId()}@gmail.com`;
    const subject = newId();
    // Opened by Gmail under 0014: verified, and nothing said who verified it.
    const [u] = await query<{ id: string }>(db.jobsUrl, `INSERT INTO users (email, email_verified_at) VALUES ($1, now()) RETURNING id`, [email]);
    await query(db.jobsUrl, `INSERT INTO accounts (user_id, provider, provider_account_id) VALUES ($1, 'google', $2)`, [u!.id, subject]);

    await migrateTestDatabase(db);
    const proved = async () => (await query<{ at: Date | null }>(db.jobsUrl, 'SELECT email_authoritative_at AS at FROM users WHERE id = $1', [u!.id]))[0]!.at;
    expect(await proved()).toBeNull();

    const app = createDb(db.appUrl, 2);
    try {
      const policy = { signup: 'open', allowlist: [], adminEmails: [] } as const;
      const another = () => googleIdentity({ sub: newId(), email, email_verified: true })!;
      expect(await signInFederated(another(), policy, 'en', app)).toEqual({ ok: false, reason: 'account_not_linked' });
      expect(await signInFederated(googleIdentity({ sub: subject, email, email_verified: true })!, policy, 'en', app)).toMatchObject({ ok: true, userId: u!.id, created: false });
      expect(await proved()).not.toBeNull();
      expect(await signInFederated(another(), policy, 'en', app)).toMatchObject({ ok: true, userId: u!.id, created: false });
    } finally {
      await app.destroy();
    }
  });

  it('lets the trash purge find what points at a lane, a board or a file by index (0014)', async () => {
    const db = await createTestDatabase();
    made.push(db);
    const c = new pg.Client({ connectionString: db.jobsUrl });
    await c.connect();
    try {
      // Empty tables: a sequential scan would be cheaper and the plan would prove nothing. Generic
      // plans, like the ones the foreign-key checks keep: their values are parameters.
      await c.query('SET enable_seqscan = off');
      await c.query('SET plan_cache_mode = force_generic_plan');
      // The lookup PostgreSQL runs for each foreign key when the purge deletes a lane, a board or a file.
      const lookups = [
        ['notes', 'lane_id', 'notes_lane_idx'],
        ['notes', 'attachment_id', 'notes_attachment_idx'],
        ['lanes', 'board_id', 'lanes_board_idx'],
        ['lanes', 'cover_id', 'lanes_cover_idx'],
      ] as const;
      for (const [i, [table, column, index]] of lookups.entries()) {
        await c.query(`PREPARE fk${i}(uuid, uuid) AS SELECT 1 FROM ONLY ${table} x WHERE $1 = ${column} AND $2 = workspace_id FOR KEY SHARE OF x`);
        const plan = (await c.query<{ 'QUERY PLAN': string }>(`EXPLAIN (COSTS OFF) EXECUTE fk${i}('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002')`)).rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(plan, `${table}.${column}`).toContain(index);
      }
    } finally {
      await c.end();
    }
  });
});
