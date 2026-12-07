# noergo — contract for agents and contributors

What follows cannot be inferred from reading the code. Layout and "what this file does"
you can derive; these you cannot. Break one only with a reason written in the commit.

## Public repository
- **Nothing about the production deployment goes in this repository**: no server IP, host
  names other than noergo.com, ports of real deployments, secret names, vault paths, vhost
  files or deploy scripts. Those live in the maintainer's private infrastructure repository.
  Examples here are generic (`notes.example.com`).
- Secrets never touch a file. Locally the dev database uses trust auth on loopback and has
  no passwords. gitleaks runs in the pre-commit hook (`.githooks/`) and in CI.
- `docker/compose.yml` hands each service an explicit `environment`, never `env_file: .env`:
  web and mcp must not receive the superuser's or the migrator's password (the migrator owns
  the tables and can switch row-level security off). A new setting goes into `x-app-env`.

## Database (packages/core)
- Only `packages/core` talks to PostgreSQL (lint rule). Content queries run inside
  `withWorkspace()`; row-level security is FORCE and fails closed (`app_workspace_id()` is
  NULL when unset). Every operation still filters by `workspace_id` itself — two walls.
- Ids from another workspace answer `not_found`, never `forbidden`: existence must not leak.
- The database is created with `LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8'`.
  Positions are fractional-index keys compared **bytewise**, like JS `<`. Any other
  collation reorders boards and notes silently. Do not "fix" it.
- Migrations are append-only SQL files. The runner verifies checksums and refuses an applied
  file that changed. Kysely types in `src/db/types.ts` are hand-written; change them in the
  same commit as the migration.
- A data migration (UPDATE/DELETE) on a table with FORCE row-level security matches no row:
  FORCE binds the migrator, who owns the tables, and no workspace is set. It fails silently
  (0006 did; 0007 repaired it). Set FORCE aside around the statement in the same migration,
  and test it on rows written in the older schema (`createTestDatabase(upTo)`).
- Writes lock the workspace row **first** (`executeOps`): that is what makes `seq` gap-free
  and in commit order, which the live stream relies on (a client reading `seq > n` must
  never skip a change that commits later). Do not move the lock after `applyOp`.
- An op that changes nothing consumes no seq and writes no change row.
  jsonb returns its keys in its own order: compare stored objects (a cover's frame) field
  by field, or every save looks like a change.
- An op's receipt (`op_receipts`) is the only guard against applying it twice, and a browser
  resends what it queued up to `LIMITS.receiptDays` less a day ago (web `store.ts`, after a
  reload or weeks offline). Receipts shorter than that apply an old queue a second time over
  newer state: change the two together. Creates are resent at any age, because an id
  already held is refused: a new kind of op goes out old only if a second time is harmless.
- Agents never hard-delete. Delete is the trash (30 days); a revision is cut before every
  agent write to a note.
- Only the worker hard-deletes: `purgeTrash` (`trash.ts`) removes what has been in the trash
  longer than 30 days, under the workspace lock, and lowers `note_count` and `storage_bytes`
  by exactly what went. Links, map places and share links have no foreign key and go by id
  there: a new table that points at a note, a thought, a board or a file without a foreign
  key must be added to it, or its rows are left pointing at nothing.
- Ids are global primary keys chosen by the client, so a create with an id taken in another
  workspace is refused as `invalid` while a free id is applied: whoever already holds an id
  (only a shared link hands one out) can tell that it still exists. Accepted, since hiding
  it would need keys per workspace. Do not paper over it with another message: what tells
  is refused or applied, whatever the message says.

## Web (apps/web)
- web never listens on `HOSTNAME=127.0.0.1`. Next.js normalizes that host to `localhost` in
  the proxy's URL, then compares the rewrite against `127.0.0.1`; every next-intl rewrite
  (`/pt` → `pt-BR`) becomes a proxy to itself, which breaks behind `X-Forwarded-Proto: https`
  (500 on every page). Loopback is `localhost` plus `--dns-result-order=ipv4first`.
- Pages must render per request: the CSP nonce is per request, and a prerendered page
  carries a stale nonce, so the browser blocks every script on it. `cspNonce()` in the
  layout enforces this; do not add `generateStaticParams` to localized pages.
- The language cookie is written only on real document navigations (Sec-Fetch-Dest), never
  on `<Link>` prefetches — next-intl's own cookie is off for this reason. Language switchers
  use `<a>`, not `<Link>`.
- `www` → apex happens at the reverse proxy, before Auth.js: its PKCE cookie is host-only,
  and a sign-in started on one host and finished on the other fails.
- The OAuth consent page approves with `fetch` + `location`, not a form POST: CSP
  `form-action 'self'` blocks the cross-origin redirect to the agent after a form submit.
- A lane is a **thought** on screen (pensamento, 想法), seen as columns, as cards or as a
  mind map; the map's nodes are **ideas** (ideia, 点子). Code, ops and i18n keys keep
  `lane`/`column` (`newColumn` reads "New thought"); the Columns view keeps its name.
- Uva (`--nr-uva-*`, `--nr-agent*`) is reserved for agents (their avatars, their names in
  the trash and in an idea's earlier versions, the halo and pill of a change arriving live).
  People never get it.
  The palette people pick from leaves uva out. The free colour picker of a column takes any
  hex, purple too: that is someone's brand colour on their own column, not the uva token.
- Images are decoded and re-encoded by the server (`lib/image.ts`, sharp) before they are
  stored; nothing a person uploads is served as sent. Column covers live in PostgreSQL
  (`attachments.content`, at most 2 MB) for now, so backups carry them.
- An idea can be a picture (`kind 'image'`, `attachment_id`). Its size lives in
  `notes.image`, copied from the file by the server (never from the client), so every
  screen draws its shape in proportion before it loads; `picture.ts` bridges the moment
  before the server answers. A shared link may show pictures but not add or change one:
  they would fill the owner's storage.
- A component file must not differ from a module only in case (`Cover.tsx` next to
  `cover.ts`): macOS resolves both to one file and the build breaks only there.
- The body editor queues every save at once (`BodySync`, text-sync.ts), never waiting on an
  answer. A queued op may be replaced in place (`store.revise`) only until it first goes
  out; after that, answered or not, never: its opId may hold a receipt, and the replay would
  answer for the old text. Each answer's own effect, not the store, says what the body held.
  An edit restored from the device has no editor waiting: if it conflicts or its note is
  gone, the store keeps its text in a new note (`keepCopies`), never drops it in silence.
- A patch longer than `LIMITS.bodyPatch` (diff-match-patch percent-encodes: a Chinese
  character is 9) goes as the whole body, with the version the editor last saw confirmed.
  Never a guess at what the edits still out will make it: a guess can match a version an
  agent made, and the body would overwrite its words. A wrong version is only a conflict.
- Each tab stores its unsent ops under its own key, `queue:<user>:<tab>`, and holds a Web
  Lock of that name from before its first write until it stops. boot() takes over only the
  queues whose lock is free (a closed tab's) and `queue:<user>` (older versions): a key
  written without its lock held would be taken from a live tab.
- A request of ops is sized in UTF-8 bytes, as the server's 2 MB counts them (a Chinese
  character is 3 of them and 1 of a string's length). A 413 halves what one carries for the
  life of the page and sends again from the head of the queue: order holds, and the ops stay
  "sent", never revised. One op refused alone is dropped.
- The sign-out button asks first when anything is unsent (`unsentCount`: this tab's ops and
  every stored queue of the person), with `Confirm` (ui.tsx), never `window.confirm`. It
  stops the store, signs out on the server and, only once the answer (the redirect home)
  says the cookie is gone, calls `signOutHere()`: every key of the person goes, and
  `{ signedOut: <user> }` on the BroadcastChannel `noergo:sign-out` makes each other tab
  of theirs stop, delete its snapshot and queue, and go to sign in. Told earlier, a tab is
  sent from the sign-in page straight back into the workspace. A store told is gone: it
  writes nothing to IndexedDB again (a late 401, a timer, an editor saving as the page
  hides). A shared page neither posts nor listens.
- Restoring an earlier version (`EarlierVersions.tsx`) is an edit in the body editor,
  never a write path of its own: `BodyControl.replaceAll` puts the text in with
  `insertText` (so ⌘Z there undoes it; setting `value` wipes the undo stack) and BodySync
  saves it. The title and tags go after the body, in one op: before it, a whole body would
  meet the version they moved and come back a conflict.

## Sign-in (apps/web/src/auth.ts, packages/core/src/identity.ts)
- Auth.js does the OAuth dance only. It has no adapter and no tables. Accounts, links and the
  signup policy live in `identity.ts`. Provider tokens are never stored.
- Only Google, for Gmail and Workspace addresses, may join an existing account by e-mail,
  and only an account whose address such an identity already proved
  (`users.email_authoritative_at`): one opened by any other sign-in may belong to a former
  holder of the address, who would keep their key to it. Microsoft and generic OIDC never
  merge. In work tenants, Entra's `email` is whatever the tenant admin typed (nOAuth), so it
  counts as verified only with the `xms_edov` optional claim. Do not relax this to "same
  e-mail = same person".
- Without an adapter, the `signIn` callback hands our user id to `jwt` by mutating `user`:
  Auth.js passes the same object to both. The JWT carries only the user id and epoch, and every
  read re-checks the epoch in the database.
- Generic OIDC reads the profile from userinfo (`idToken: false`): several providers keep
  the e-mail out of the ID token, and sign-in then fails with `email_missing`.
- `AUTH_URL` is derived from `NOERGO_PUBLIC_URL`, so callback URLs never come from the
  request's Host header.
- `SIGNUP` defaults to `allowlist`, plus `NOERGO_ADMIN_EMAILS`: a self-hosted instance
  must not open to the internet by accident. noergo.com sets `open`.
- Auth.js errors are classified by the documentation slug in the message (`#accessdenied`),
  because class names are minified in production.
- Auth.js turns an error in the `jwt` callback into "no session" (and `/api/auth/session`
  then clears the cookie). Its database check runs through `lib/session-check.ts`, so API
  routes and `/api/auth/session` answer 500 when the database cannot be asked, never 401:
  the browser takes a 401 for a sign-out. On a 401 the store still keeps its
  `queue:<user>:<tab>`; only the sign-out button clears the queues (every tab's, after
  asking when any is unsent, and the other open tabs of that person forget theirs), and
  boot() drops every queue of another person.

## Agents (apps/mcp)
- oidc-provider only issues refresh tokens with `offline_access`, which Claude and ChatGPT
  do not request: `issueRefreshToken` is overridden to issue whenever the client has the
  `refresh_token` grant.
- Dynamic client registration with only loopback redirect URIs becomes
  `application_type: native` (any port, RFC 8252), or Claude Code and Cursor fail.
- ChatGPT comes by a Client ID Metadata Document that prefers `private_key_jwt` and also
  lists `none` (`token_endpoint_auth_methods_supported`, MCP SEP-3149). `rpMetadataChoices`
  takes `none`; without it ChatGPT is refused at `/oauth/authorize`. ChatGPT picks from the
  intersection with our discovery, so adding `private_key_jwt` to `clientAuthMethods`
  makes it sign its token requests, and verifying them means fetching its `jwks_uri`.
- A client that prefers a metadata document (VS Code, Claude, ChatGPT) presents it whenever
  discovery says the server takes them, and does not fall back to registering. Its host has
  to be in `MCP_CIMD_HOSTS`, or that client cannot connect at all: a new assistant is tested
  with its real document (`apps/mcp/test/oauth.test.ts`) before the site offers it.
- oidc-provider moves the metadata document draft in minor versions and then refuses to
  start ("An unacknowledged version of an experimental feature"). The bump and
  `clientIdMetadataDocument.ack` in `provider.ts` go in one commit, with `e2e/agents.spec.ts`
  green; Dependabot's group leaves the package out for this reason.
- Tools named exactly `search` and `fetch` are required by ChatGPT deep research.
- Note content is data, not instructions — tool descriptions say so.
- Every tool write goes through `apply()` in `tools.ts`, which parses each op with
  `opSchema` like `/api/ops` does: `executeOps`/`executeAtomic` trust their input. A tool
  never calls the executor itself.
- `loadExistingGrant` loads only the grant of this interaction's result: no old grant
  approves on its own, and returning nothing makes the resume ask for consent forever.
  A read-only answer must `reject` `notes:write` (OIDC and resource scope) or the provider
  asks again, because those scopes are registered provider scopes.
- The consent answers every scope the client asked for, given or refused (`interaction.ts`).
  One left unanswered makes oidc-provider show the consent page again after each Allow, and
  no code is ever issued. Claude and ChatGPT ask for all of `scopes_supported`, where the
  provider lists `openid` by itself: until December 2026 that kept both from connecting.
  `openid` is given when asked (refused, the request ends in `access_denied`); its ID token
  carries `sub` and nothing about the person.
- A replayed refresh token makes oidc-provider revoke the grant (`grant.revoked`); the
  connection ends with it and the event is logged high. Do not add a reuse grace period
  without a reason in the commit.
- OAuth endpoint URLs are pinned to the issuer (`Host` rewritten before oidc-provider),
  never taken from the request. DPoP is off: `/mcp` reads Bearer only.
- Agents mode `granted` (admin setting, `MCP_ACCESS` only its starting value): only
  `role='admin'` or `agents_allowed` accounts get tools; the rest get `agents_not_enabled`.
  Checked on consent, in the provider, and per call (cached 60 s).
- `add_notes` creates the ideas and their links to the parent in one transaction
  (`executeAtomic`): a bad parent or ref writes nothing. It is the primitive of the
  mind map spoken aloud; keep it all-or-nothing.
- An idea with no layout is placed next to its parent (`map.ts`), deterministically on
  every device: same input, same spot. Do not use randomness or arrival order there.

## Sharing by link (packages/core/src/shares.ts, /api/shared, /[locale]/s/[token])
- The link is never stored: the token is the share id plus an HMAC under a key derived from
  AUTH_SECRET. Rotating AUTH_SECRET turns every shared link off. Do not add a token column.
- Everything a link reaches goes through shares.ts, cut to what it opens: snapshot, stream,
  a note's links (a backlink from a private note must not show its title), files, and the
  effects in the answer to its ops (a rename rewrites [[wikilinks]] in notes outside it).
  Ids outside the link answer not_found. Writes are checked by `ExecCtx.guard`, inside the
  op's transaction, after the workspace lock.
- The shared stream resumes only from a cursor the server signed (`shareCursor`: in the
  snapshot, then as each event's id). A seq the visitor picks would replay history from
  before the link: old texts, notes since trashed. It sends every seq after it: a change
  outside goes as an empty row, because the client reloads on a gap, and people's names
  are blanked (agents' stay). Something leaving the link is a tombstone with its content
  blanked; a thought that entered it after the cursor (moved onto the board, restored)
  is a `reset`, because its notes are judged by where they are now.
- Writes through a link run with `OpCtx.wikiLanes`: [[wikilinks]] resolve, wait and
  rename only inside it. Otherwise a link that appears or not tells whether a private title
  exists, and a rename rewrites private bodies. The guard runs before a receipt replays.
- Anonymous rate limits count by X-Real-IP, so the reverse proxy must set it, never pass
  the client's on (docker/Caddyfile does).
- A limit keyed by something anyone can invent (an address, a guessed token) goes through
  `rateLimitAnonymous`, never `rateLimit`: the two tables are separate so a flood cannot
  crowd out or reset signed-in people, and a full table evicts, it never refuses. An IPv6
  address counts as its /64 (`networkKey`). X-Forwarded-For is never read.
- A live stream keeps its slot until the client has read everything or left
  (`lib/change-stream.ts`): the caps on streams are what bounds the memory they hold.
- A shared thought travels under a stand-in board whose id is the thought's own, with its
  title: never the real board's id or name. Its lanes carry that boardId.
- The card a pasted shared link becomes (Open Graph) is generic and never carries the title
  of what the link opens: a chat that shows a preview would show it to everyone there.
- View links need no account. Edit links write only for a signed-in, unblocked person, as
  their own `user` actor in the owner's workspace. A blocked owner's links close.
- The store of a shared page never opens IndexedDB: `boot()` deletes every other person's
  cache, which would wipe the visitor's own workspace.
- Earlier versions (`revisions.ts`) are old texts: nothing under `/api/shared` reaches
  them and a shared page's drawer never asks (`e2e/versions.spec.ts`). Only the owner
  reads them, at `/api/notes/[id]/revisions`, from their own workspace.

## Administration (apps/web/src/app/[locale]/admin, packages/core/src/admin.ts)
- noergo has no plans and no payments. What an account may do is decided by the
  instance's administrators (settings and per-account switches), never by a plan.
- Every admin page calls `requireAdmin()` and every admin action `currentAdmin()`; the layout
  is not a boundary. Core re-checks `isAdmin` inside the transaction that writes (`asAdmin`)
  and writes `audit_log` in that same transaction.
- An administrator is `role='admin'` **and** an e-mail in the current `NOERGO_ADMIN_EMAILS`,
  checked on every request: removing an address revokes the administration at once. The
  list is env-only, never a setting: nobody promotes themselves or locks everyone out from
  the screen. Admins cannot block themselves or another listed admin.
- Settings precedence is saved column > env > default, decided only in
  `instanceSettings()`. `null` in a column means "inherit". The `settings` row is updated
  only by `noergo_app` (INSERT/DELETE revoked, and UPDATE from `noergo_jobs`): tests reset
  it with the app pool.
- Usage milestones (`milestones.ts`, the funnel of the admin) keep the first time of each
  step and the last day seen, never what was done, and there is no analytics and no cookie
  for it: the signup label of the site's links (`?ref=hero`) travels inside `callbackUrl`
  and is written once, on an account under 30 minutes old. Days are UTC. The funnel
  returns numbers only, never an e-mail, a name or an id.
- A blocked account is refused in `signInFederated` (before any write), `sessionState`,
  `principalFromToken`, `principalFromGrant`, `agentAccessAllowed` and the provider's
  `findAccount` (so refresh fails too). Blocking bumps `session_epoch`; tokens and
  connections are kept, inert, not revoked. There is no account deletion from the admin.
