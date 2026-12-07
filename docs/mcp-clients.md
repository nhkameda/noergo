# Connecting agents

noergo is an MCP server at `https://<your domain>/mcp` (Streamable HTTP). Clients sign in
with OAuth 2.1 on their own; the person approves on noergo's consent page, choosing
read-only if they want, and can disconnect any client on the Agents page
(`/agents`). For anything without OAuth, a personal token from the same page goes in the
`Authorization: Bearer nrg_…` header.

What each client supports changes often. This is what their documentation said on
2026-12-07; check it again before relying on it. The Agents page shows the same facts,
with the links and commands built for your instance's address.

| Client | How to add it | Who can add it | Sign-in | Writes | Phone and voice |
|---|---|---|---|---|---|
| Claude (claude.ai, desktop, phone) | Link: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=<percent-encoded server URL>` opens the dialog prefilled; the person reviews and confirms. Owners of Team and Enterprise use the same query on `/admin-settings/connectors`. By hand: Customize → Connectors → + Add → Add custom connector | Free (one custom connector), Pro, Max, Ultra, Team and Enterprise. On Team and Enterprise an Owner adds it; members then click Connect | OAuth: client metadata document (recommended), or dynamic registration | yes; per tool: Always allow, Needs approval or Blocked | the phone app uses a connector added on the web or desktop (adding from the phone is in beta); custom connectors in voice are not documented |
| Grok (grok.com) | `https://grok.com/connectors` → New Connector → Custom, then the server URL | "Connectors are available to all Grok users"; whether custom ones are on every plan is not documented. On Business and Enterprise an admin adds them | not documented for custom connectors | the product page says "write back"; whether it confirms first is not documented | connectors are on web, iOS and Android; adding a custom one from the phone and voice are not documented |
| ChatGPT | `https://chatgpt.com/plugins` → + → Add custom MCP server → name, server URL under Connection, OAuth → Create as a plugin. No prefilled link exists. Developer mode is no longer needed | Business, Enterprise and Edu, on the web (Business: admins and owners; Enterprise and Edu: whoever the admin allows). Pro with read/fetch only. Free, Go and Plus are not mentioned | OAuth: client metadata document, or dynamic registration | Business, Enterprise and Edu; writes ask for confirmation by default | adding is web only; use in the phone app or in voice is not documented |
| Claude Code | `claude mcp add --transport http noergo https://<your domain>/mcp`, then `/mcp` to sign in | n/a | OAuth: client metadata document or dynamic registration, found on its own | yes, with approval | n/a |
| Grok Build (formerly Cursor) | Link: `cursor://anysphere.cursor-deeplink/mcp/install?name=noergo&config=<base64 of {"url":"https://<your domain>/mcp"}>` (the `cursor://` scheme still works after the rename). Or `~/.cursor/mcp.json`: `{"mcpServers": {"noergo": {"url": "https://<your domain>/mcp"}}}` | n/a | OAuth: dynamic registration, loopback redirect | yes; asks before using a tool by default | n/a |
| VS Code (GitHub Copilot) | Link: `vscode:mcp/install?` + `encodeURIComponent(JSON.stringify({name: "noergo", type: "http", url: "https://<your domain>/mcp"}))` (JSON, not base64); it opens the server's details for review. From a web page, inside `https://vscode.dev/redirect?url=` | n/a | OAuth: client metadata document (preferred), or dynamic registration | not documented | n/a |
| Antigravity CLI (replaced the Gemini CLI for Google AI Pro, Ultra and free use on 2026-06-18) | `agy mcp add --type http noergo https://<your domain>/mcp` | n/a | OAuth: client metadata document or dynamic registration, handled by the CLI | not documented | n/a |
| Gemini app | gemini.google.com → Settings → Connected Apps → Add a custom app, then the server URL. Web only | personal account, 18 or over, in the United States, in English, with History on; plans are not documented | OAuth: dynamic registration, or credentials under Advanced features | yes; every write is confirmed by hand | the phone app uses it once added on the web; Gemini Live is not documented |
| Any other MCP client | Streamable HTTP at `https://<your domain>/mcp` | n/a | OAuth; without it, a personal token as `Authorization: Bearer nrg_…` | yes, unless read-only | n/a |

The hosted server is in the official MCP registry as `com.noergo/noergo` (`server.json` at the
root of this repository). [nhkameda/noergo-plugin](https://github.com/nhkameda/noergo-plugin)
packages its address with three skills as a plugin for Claude Code, Codex and Gemini CLI;
someone hosting their own replaces the address in its manifests.

Voice APIs that take a remote MCP server as a tool (OpenAI Realtime, xAI's Voice Agent)
can use a personal token as the `authorization` of that tool.

## What the server offers

- **Discovery.** A call without a token gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
  That document names the authorization server (the site itself), whose metadata is at
  `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration`.
- **Clients.** A client metadata document (`client_id` is an `https://` URL) is fetched only
  from the hosts in `MCP_CIMD_HOSTS`. Any other client registers at `/oauth/register`
  (20 registrations per hour per address; one never used is removed after a day). A client
  whose redirect URIs are all loopback becomes a native app, so any port matches.
- **Tokens.** PKCE S256 is required. Access tokens are opaque, last an hour and are valid
  only for `/mcp` (resource indicators). Refresh tokens rotate; a refresh token used twice
  ends the whole connection. Scopes: `notes:read`, `notes:write`.
- **Calls.** Stateless: no session id, every POST carries its token. 120 calls per minute
  per connection. A browser `Origin` other than the site's is refused.
- **Read-only.** A write through a read-only connection or token is refused with
  `read_only_connection`, and the message tells the agent what the person does to allow it
  (connect again without "Read only", or create another token).
- **Listing.** The server names itself with icons the web app serves
  (`/apple-touch-icon.png`, `/favicon.svg`). `server.json` at the root of the repository
  is noergo.com's entry in the MCP Registry; an instance of your own does not need it.

## Tools

Read: `search`, `fetch` (the pair ChatGPT's deep research expects), `list_boards`,
`get_thought`, `get_open_thought`, `get_recent_activity`. Write: `create_board`,
`update_board`, `create_thought`, `update_thought`, `add_notes`, `update_note`,
`append_to_note`, `edit_note_text`, `connect_notes`, `disconnect_notes`, `move_note`,
`place_ideas`, `organize_map`, `archive_note`. Every tool has `readOnlyHint`,
`destructiveHint` and `openWorldHint`, so clients can ask before a change.

For a mind map spoken aloud, the agent calls `get_open_thought` (the thought the person
has on screen) and then `add_notes` with a few ideas at a time, each hanging from the
thought or from an earlier idea. They appear on the open map as they are written.

The map lays itself out from that tree (on both sides of the centre, to one side, or
downward), each main branch in a colour of its own, so the agent never places ideas by
position. `organize_map` picks the layout, clears per-idea colours so each branch keeps
one, and folds what is deeper than the levels that matter; `place_ideas` moves ideas under
another parent or among their siblings, with what hangs from them. `get_thought` tells
each idea's parent and level. A map someone arranged by hand is free: it keeps their
places until a layout is picked again.
