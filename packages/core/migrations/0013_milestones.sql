-- Usage milestones, for the funnel an administrator reads (packages/core/src/milestones.ts):
-- the account was created, its person changed something, came back on another day, connected
-- an agent, the agent wrote. Only the first time of each is kept, and the last day seen, never
-- what was done. signup_ref is the short label the site puts on its links (/en/app?ref=hero),
-- never a URL or a referrer. Days are UTC days.
ALTER TABLE users
  ADD COLUMN signup_ref text CHECK (signup_ref ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  ADD COLUMN first_change_at timestamptz,
  ADD COLUMN last_seen_on date;
ALTER TABLE agent_connections ADD COLUMN first_write_at timestamptz;
ALTER TABLE api_tokens ADD COLUMN first_write_at timestamptz;

-- The accounts from before this file, from the change log (kept 90 days, so all of it here).
-- A person's change is one their own user actor made in their own workspace: the seed of a new
-- workspace writes no change row (and its actor is the system's), and an edit through someone
-- else's shared link is not counted live either (apps/web, /api/ops only). The last day seen
-- is the later of their last such change and their last sign-in.
-- FORCE row-level security binds the migrator, who sets no workspace, so each table read here
-- sets it aside for these statements (see 0007).
ALTER TABLE changes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE actors NO FORCE ROW LEVEL SECURITY;
ALTER TABLE workspaces NO FORCE ROW LEVEL SECURITY;

UPDATE users u
SET first_change_at = own.first_at,
    last_seen_on = (greatest(own.last_at, login.last_at) AT TIME ZONE 'UTC')::date
FROM users x
LEFT JOIN (
  SELECT a.user_id, min(c.created_at) AS first_at, max(c.created_at) AS last_at
  FROM changes c
  JOIN actors a ON a.id = c.actor_id AND a.workspace_id = c.workspace_id
  JOIN workspaces w ON w.id = c.workspace_id AND w.owner_id = a.user_id
  WHERE a.kind = 'user'
  GROUP BY a.user_id
) own ON own.user_id = x.id
LEFT JOIN (SELECT user_id, max(last_login_at) AS last_at FROM accounts GROUP BY user_id) login ON login.user_id = x.id
WHERE x.id = u.id AND (own.user_id IS NOT NULL OR login.last_at IS NOT NULL);

UPDATE agent_connections k
SET first_write_at = w.at
FROM (
  SELECT a.connection_id, min(c.created_at) AS at
  FROM changes c
  JOIN actors a ON a.id = c.actor_id AND a.workspace_id = c.workspace_id
  WHERE a.kind = 'agent' AND a.connection_id IS NOT NULL
  GROUP BY a.connection_id
) w
WHERE w.connection_id = k.id;

UPDATE api_tokens k
SET first_write_at = w.at
FROM (
  SELECT a.token_id, min(c.created_at) AS at
  FROM changes c
  JOIN actors a ON a.id = c.actor_id AND a.workspace_id = c.workspace_id
  WHERE a.kind = 'token' AND a.token_id IS NOT NULL
  GROUP BY a.token_id
) w
WHERE w.token_id = k.id;

ALTER TABLE changes FORCE ROW LEVEL SECURITY;
ALTER TABLE actors FORCE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
