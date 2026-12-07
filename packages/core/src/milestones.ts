import { isAdmin } from './admin';
import type { AgentPrincipal } from './agents';
import { getDb, isUuid, sql, type Db } from './db';
import { DomainError } from './errors';

/**
 * Usage milestones, for the funnel an administrator reads: the account was created, its
 * person changed something, came back on another day, connected an agent, the agent wrote.
 * Only the first time of each is kept (and the last day the app was opened), never what was
 * done; no cookie, nothing sent anywhere. signup_ref is the short label the site puts on its
 * links (`/en/app?ref=hero`), never a URL or a referrer. Days are UTC days. (0013)
 *
 * The writes are single conditional UPDATEs on tables without row-level security (users,
 * agent_connections, api_tokens), and none of them throws: measuring must not break a
 * request. Each process remembers whom it already marked, so a busy person costs one write
 * per process (per day, for touchSeen), not one per request.
 */

/** The pattern of a signup label; the CHECK on users.signup_ref says the same. */
export const SIGNUP_REF = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const isSignupRef = (value: unknown): value is string => typeof value === 'string' && SIGNUP_REF.test(value);

/** Past this many entries, a cache of what was marked starts over; a forgotten id costs one UPDATE that matches nothing. */
const REMEMBER_MAX = 10_000;
const changed = new Set<string>();
const wrote = new Set<string>();
const seen = new Map<string, string>();

function remember(set: Set<string>, key: string): void {
  if (set.size >= REMEMBER_MAX) set.clear();
  set.add(key);
}

/** One JSON line, without ids: the error is about the database, not about the person. */
function failed(milestone: string, err: unknown): void {
  console.error(JSON.stringify({ milestone, error: (err as Error)?.message ?? String(err) }));
}

/** Today, as the UTC day YYYY-MM-DD. */
const utcDay = (): string => new Date().toISOString().slice(0, 10);

/** The person changed something in their own workspace (not through someone else's shared link). */
export async function noteFirstChange(userId: string, db: Db = getDb()): Promise<void> {
  if (!isUuid(userId) || changed.has(userId)) return;
  try {
    await db.updateTable('users').set({ first_change_at: sql<Date>`now()` }).where('id', '=', userId).where('first_change_at', 'is', null).execute();
    remember(changed, userId);
  } catch (err) {
    failed('first_change', err);
  }
}

/**
 * The person opened the app today. The day is the app server's UTC day, so the cache and the
 * column agree; the column only moves forward, should two servers' clocks straddle midnight.
 */
export async function touchSeen(userId: string, db: Db = getDb()): Promise<void> {
  const today = utcDay();
  if (!isUuid(userId) || seen.get(userId) === today) return;
  try {
    await db
      .updateTable('users')
      .set({ last_seen_on: today })
      .where('id', '=', userId)
      .where((eb) => eb.or([eb('last_seen_on', 'is', null), eb('last_seen_on', '<', today)]))
      .execute();
    if (seen.size >= REMEMBER_MAX) seen.clear();
    seen.set(userId, today);
  } catch (err) {
    failed('seen', err);
  }
}

/**
 * The label of the site's link the account came from. Taken once, and only in the first
 * half hour of the account: an old account that follows a marked link later is not
 * relabelled. Anything that is not a label is ignored.
 */
export async function recordSignupRef(userId: string, ref: string, db: Db = getDb()): Promise<void> {
  if (!isUuid(userId) || !isSignupRef(ref)) return;
  try {
    await db
      .updateTable('users')
      .set({ signup_ref: ref })
      .where('id', '=', userId)
      .where('signup_ref', 'is', null)
      .where('created_at', '>', sql<Date>`now() - interval '30 minutes'`)
      .execute();
  } catch (err) {
    failed('signup_ref', err);
  }
}

/** An agent wrote, through the OAuth connection or the personal token it came with. */
export async function noteAgentWrite(principal: Pick<AgentPrincipal, 'kind' | 'id'>, db: Db = getDb()): Promise<void> {
  const key = `${principal.kind}:${principal.id}`;
  if (!isUuid(principal.id) || wrote.has(key)) return;
  try {
    if (principal.kind === 'agent') {
      await db.updateTable('agent_connections').set({ first_write_at: sql<Date>`now()` }).where('id', '=', principal.id).where('first_write_at', 'is', null).execute();
    } else {
      await db.updateTable('api_tokens').set({ first_write_at: sql<Date>`now()` }).where('id', '=', principal.id).where('first_write_at', 'is', null).execute();
    }
    remember(wrote, key);
  } catch (err) {
    failed('agent_write', err);
  }
}

// ───────────────────────────── one account's first steps, for its own screen

/** How far one account got with agents: the app's "First steps" list reads it. */
export interface FirstSteps {
  /**
   * It has an agent at hand now: a personal token that is neither revoked nor expired, or an
   * OAuth connection that is not revoked and was used. The connection row is written at
   * consent, before the client fetches its token; many never get further, and those are not
   * an agent connected.
   */
  connected: boolean;
  /** One of its connections or tokens wrote, revoked since or not. */
  agentWrote: boolean;
}

/**
 * The first steps of one account, in one query. Like the marks above it never throws: a list
 * of hints must not break the page that shows it, and an error answers "not yet" to both.
 */
export async function firstSteps(userId: string, db: Db = getDb()): Promise<FirstSteps> {
  const none: FirstSteps = { connected: false, agentWrote: false };
  if (!isUuid(userId)) return none;
  try {
    const { rows } = await sql<FirstSteps>`
      SELECT
        EXISTS (SELECT 1 FROM api_tokens t WHERE t.user_id = ${userId} AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()))
          OR EXISTS (SELECT 1 FROM agent_connections c WHERE c.user_id = ${userId} AND c.revoked_at IS NULL AND c.last_used_at IS NOT NULL) AS connected,
        EXISTS (SELECT 1 FROM agent_connections c WHERE c.user_id = ${userId} AND c.first_write_at IS NOT NULL)
          OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.user_id = ${userId} AND t.first_write_at IS NOT NULL) AS "agentWrote"`.execute(db);
    const row = rows[0];
    return row ? { connected: row.connected === true, agentWrote: row.agentWrote === true } : none;
  } catch (err) {
    failed('first_steps', err);
    return none;
  }
}

// ───────────────────────────── the funnel, for the administrator

/**
 * Accounts at each step. The steps are not nested: an account whose agent wrote may never
 * have changed anything by hand, so a step can count more than the one before it.
 */
export interface FunnelCounts {
  /** Accounts created. */
  accounts: number;
  /** Of them, whose person changed something in their own workspace. */
  changed: number;
  /** Whose person opened the app on a later UTC day than the one the account was created on. */
  cameBack: number;
  /** That have ever had an agent connection or a personal token, revoked since or not. */
  connected: number;
  /** One of whose connections or tokens wrote. */
  agentWrote: number;
}

export interface FunnelWeek extends FunnelCounts {
  /** The Monday that starts the UTC week the accounts were created in, YYYY-MM-DD. */
  week: string;
}

export interface FunnelByRef extends FunnelCounts {
  /** The signup label, or null for the accounts that came without one. */
  ref: string | null;
}

export interface FunnelByClient {
  /** 'oauth': connections whose agent registered under `client`; 'token': every personal token, in one row. */
  kind: 'oauth' | 'token';
  /** agent_connections.client_name as the agent registered it ('' when it gave none); '' for tokens. */
  client: string;
  /** Connections (or tokens) ever made, revoked since or not. */
  connections: number;
  /** Accounts that made them. */
  accounts: number;
  /** Connections (or tokens) whose agent wrote. */
  wrote: number;
  /** Accounts with at least one of those that wrote. */
  accountsWrote: number;
}

export interface FunnelOverview {
  /** The moment the numbers describe, ISO 8601. */
  at: string;
  /** Every account. */
  total: FunnelCounts;
  /** Accounts created in the 30 days before `at`. */
  last30Days: FunnelCounts;
  /** By the UTC week of creation: the week of `at` and the 11 before it, oldest first, empty weeks included. */
  weeks: FunnelWeek[];
  /** By signup label, largest first, at most FUNNEL_GROUPS rows. */
  byRef: FunnelByRef[];
  /** By agent client, OAuth clients largest first, then the personal tokens' row; at most FUNNEL_GROUPS OAuth rows. */
  byClient: FunnelByClient[];
}

export const FUNNEL_WEEKS = 12;
/** Labels and client names are chosen by whoever signs up or registers a client; the page shows the largest groups. */
export const FUNNEL_GROUPS = 100;

/**
 * The funnel, in plain numbers: never an e-mail, a name or an id. Blocked and deleted
 * accounts are left out everywhere, with their connections and tokens: they are not
 * someone the instance is trying to keep. Read in one read-only snapshot, so the numbers
 * agree with each other. Only an administrator may read it (checked here again, as every
 * function of admin.ts that writes does); it writes nothing, so no audit_log line.
 */
export async function funnelOverview(
  adminId: string,
  opts: { now?: Date; env?: NodeJS.ProcessEnv } = {},
  db: Db = getDb(),
): Promise<FunnelOverview> {
  const now = opts.now ?? new Date();
  const at = sql`${now.toISOString()}::timestamptz`;
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (tx) => {
      if (!(await isAdmin(adminId, tx, opts.env ?? process.env))) throw new DomainError('forbidden', 'only an administrator can do this');
      // One row per account still in use, with the steps it reached.
      const people = sql`
        SELECT u.id, u.created_at, u.signup_ref,
          u.first_change_at IS NOT NULL AS changed,
          coalesce(u.last_seen_on > (u.created_at AT TIME ZONE 'UTC')::date, false) AS came_back,
          EXISTS (SELECT 1 FROM agent_connections c WHERE c.user_id = u.id)
            OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.user_id = u.id) AS connected,
          EXISTS (SELECT 1 FROM agent_connections c WHERE c.user_id = u.id AND c.first_write_at IS NOT NULL)
            OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.user_id = u.id AND t.first_write_at IS NOT NULL) AS agent_wrote
        FROM users u
        WHERE u.deleted_at IS NULL AND u.blocked_at IS NULL`;
      const counts = sql`
        count(p.id) AS accounts,
        count(p.id) FILTER (WHERE p.changed) AS changed,
        count(p.id) FILTER (WHERE p.came_back) AS "cameBack",
        count(p.id) FILTER (WHERE p.connected) AS connected,
        count(p.id) FILTER (WHERE p.agent_wrote) AS "agentWrote"`;
      const week = sql`date_trunc('week', ${at} AT TIME ZONE 'UTC')`;

      const total = await sql<FunnelCounts>`WITH p AS (${people}) SELECT ${counts} FROM p`.execute(tx);
      const recent = await sql<FunnelCounts>`WITH p AS (${people}) SELECT ${counts} FROM p WHERE p.created_at > ${at} - interval '30 days'`.execute(tx);
      const weeks = await sql<FunnelWeek>`
        WITH p AS (${people}),
          w AS (SELECT generate_series(${week} - make_interval(weeks => ${FUNNEL_WEEKS - 1}), ${week}, interval '1 week') AS week)
        SELECT to_char(w.week, 'YYYY-MM-DD') AS week, ${counts}
        FROM w LEFT JOIN p ON date_trunc('week', p.created_at AT TIME ZONE 'UTC') = w.week
        GROUP BY w.week
        ORDER BY w.week`.execute(tx);
      const byRef = await sql<FunnelByRef>`
        WITH p AS (${people})
        SELECT p.signup_ref AS ref, ${counts}
        FROM p
        GROUP BY p.signup_ref
        ORDER BY count(p.id) DESC, p.signup_ref NULLS FIRST
        LIMIT ${FUNNEL_GROUPS}`.execute(tx);
      const byClient = await sql<FunnelByClient>`
        SELECT * FROM (
          (SELECT 'oauth' AS kind, c.client_name::text AS client,
             count(*) AS connections,
             count(DISTINCT c.user_id) AS accounts,
             count(*) FILTER (WHERE c.first_write_at IS NOT NULL) AS wrote,
             count(DISTINCT c.user_id) FILTER (WHERE c.first_write_at IS NOT NULL) AS "accountsWrote"
           FROM agent_connections c JOIN users u ON u.id = c.user_id
           WHERE u.deleted_at IS NULL AND u.blocked_at IS NULL
           GROUP BY c.client_name
           ORDER BY count(*) DESC, c.client_name
           LIMIT ${FUNNEL_GROUPS})
          UNION ALL
          SELECT 'token', '',
             count(*),
             count(DISTINCT t.user_id),
             count(*) FILTER (WHERE t.first_write_at IS NOT NULL),
             count(DISTINCT t.user_id) FILTER (WHERE t.first_write_at IS NOT NULL)
           FROM api_tokens t JOIN users u ON u.id = t.user_id
           WHERE u.deleted_at IS NULL AND u.blocked_at IS NULL
        ) x
        ORDER BY x.kind, x.connections DESC, x.client`.execute(tx);
      return { at: now.toISOString(), total: total.rows[0]!, last30Days: recent.rows[0]!, weeks: weeks.rows, byRef: byRef.rows, byClient: byClient.rows };
    });
}
