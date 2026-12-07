<p align="center"><img src="brand/svg/noergo-horizontal.svg" alt="noergo" width="300"></p>

<p align="center"><b>The whiteboard for your AI agents.</b><br>
Talk to ChatGPT, Claude or Grok and watch the mind map draw itself.</p>

<p align="center">
<a href="https://noergo.com">noergo.com</a> ·
<a href="https://noergo.com/demo">Live demo</a> ·
<a href="docs/mcp-clients.md">Connect an agent</a> ·
<a href="docs/self-hosting.md">Self-host</a> ·
<a href="README.pt-BR.md">Português</a> ·
<a href="README.zh-CN.md">中文</a>
</p>

<p align="center">
<a href="https://github.com/nhkameda/noergo/releases"><img src="https://img.shields.io/github/v/release/nhkameda/noergo?label=release" alt="Latest release"></a>
<a href="https://github.com/nhkameda/noergo/actions/workflows/ci.yml"><img src="https://github.com/nhkameda/noergo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/nhkameda/noergo" alt="License: AGPL-3.0"></a>
</p>

<p align="center"><a href="https://noergo.com/demo"><img src="docs/img/map-en.gif" alt="A mind map called “Launch the newsletter” growing on screen: an agent writes each idea and five branches in five colours spread from the centre" width="920"></a></p>

<p align="center"><sub>Recorded from the real app while an agent writes over MCP. <a href="https://noergo.com/demo">Open this map</a> · <a href="https://noergo.com/assets/filme/noergo-en.mp4">Watch the 36-second video</a> (with sound)</sub></p>

## What it is

You think out loud with the assistant you already use. noergo is where that thinking lands:
the assistant adds ideas to the thought you have open, hangs each one from its parent, and
the map grows on your screen while you speak.

A **thought** is anything you are working out: a trip, a launch, a book. Its ideas can be
looked at three ways, and it is the same content in all of them.

| Columns | Cards | Mind map |
|---|---|---|
| <img src="docs/img/columns-en.png" alt="A board in the Columns view: four coloured columns, each idea a card" width="290"> | <img src="docs/img/cards-en.png" alt="The same board in the Cards view: four tiles with their covers" width="290"> | <img src="docs/img/mindmap-en.png" alt="The thought “Launch the newsletter” as a mind map" width="290"> |
| Each thought is a column and each idea a card you drag. | Each thought is a tile with its cover and colour. | The thought sits in the middle and its ideas branch out. |

What an agent writes carries its name and shows up highlighted as it arrives. An agent never
deletes for good: what it removes waits 30 days in the Trash, where you restore it, and an
idea's text is kept before each of its edits, to read and restore under Earlier versions.

## Connect your agent in a minute

noergo is a remote [MCP](https://modelcontextprotocol.io) server. On the hosted instance its
address is:

```
https://noergo.com/mcp
```

| Assistant | How |
|---|---|
| Claude | [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=https%3A%2F%2Fnoergo.com%2Fmcp): the connector dialog opens filled in |
| Claude Code | `claude mcp add --transport http noergo https://noergo.com/mcp`, then `/mcp` |
| ChatGPT | Plugins → + → Add custom MCP server. Business, Enterprise and Edu; Pro reads only |
| Grok | grok.com/connectors → New Connector → Custom |
| Grok Build, VS Code, Antigravity, Gemini | One click or one command each, on the [Agents page](https://noergo.com/agents) |

Coding agents can also install noergo as a plugin, which adds three skills for mind maps:
[nhkameda/noergo-plugin](https://github.com/nhkameda/noergo-plugin) (Claude Code, Codex, Gemini CLI).
The server is in the official MCP registry as `com.noergo/noergo`.

The assistant signs in with OAuth 2.1 by itself. You approve on noergo's consent page, where
you can make the connection read-only, and you can end it at any time. Then open a thought
and say something like:

> Create a thought in noergo called "Launch the newsletter" and map it out: who it is for,
> the first five issues, the rhythm, where to tell people.

[docs/mcp-clients.md](docs/mcp-clients.md) has the tools and what each assistant supports,
as their documentation said on 7 December 2026.

## Run your own

One Docker image and PostgreSQL 18. A self-hosted instance has every feature: noergo has no
plans and nothing to pay.

```sh
git clone https://github.com/nhkameda/noergo.git && cd noergo
cp docker/.env.example docker/.env      # fill it in; every secret: openssl rand -hex 32
docker compose -f docker/compose.yml --env-file docker/.env --profile caddy up -d
```

Sign in with the address you put in `NOERGO_ADMIN_EMAILS`. Nobody else can create an account
until you say so on the administration page, which also decides who may connect agents and
how much each account may store. [Self-hosting guide](docs/self-hosting.md) ·
[Configuration](docs/configuration.md)

## How it is built

- **TypeScript, in one repository**: a Next.js app, an MCP server that is its own OAuth 2.1
  authorization server, a worker, and PostgreSQL 18. No other service to run.
- **Two walls between accounts**: every query filters by workspace, and row-level security
  is forced in the database and fails closed.
- **Live**: each change gets a sequence number in commit order and reaches every open screen
  over Server-Sent Events. Edits made offline wait in the browser and are sent on reconnect.
- **In the open**: [CLAUDE.md](CLAUDE.md) holds the rules that are not visible in the code,
  and [docs/architecture.md](docs/architecture.md) the map. The code is written with AI
  assistance (Claude Code) and reviewed by the maintainer; every change goes through type
  checks, unit tests, Playwright end-to-end tests, CodeQL and a secret scan.

## The name

*Noos* (mind) and *ergon* (work), from the Greek: the work of the mind.

## Status

Live on noergo.com since October 2026 and released as
[v0.1.0](https://github.com/nhkameda/noergo/releases): boards, thoughts as columns, cards
and mind maps, pictures, sharing by link, live sync across devices, agents over MCP.

Next: the mind map drawn inside the chat itself (MCP Apps), board templates, export and
import (Markdown, PNG, SVG), an installable app.

## Contribute

noergo grows with the ideas of the people who use it.

- **Ideas and questions**: [Discussions](https://github.com/nhkameda/noergo/discussions).
  An idea that gathers interest becomes an issue.
- **Bugs**: [Issues](https://github.com/nhkameda/noergo/issues).
- **Code and translations**: read [CONTRIBUTING.md](CONTRIBUTING.md); small pull requests,
  with tests, in the three languages, signed off (DCO).
- **Vulnerabilities**: privately, never in an issue; see [SECURITY.md](SECURITY.md).

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development

Requirements: Node.js 22, PostgreSQL 18 (Homebrew `postgresql@18`, or set `PG_BIN`).

```sh
npm install
git config core.hooksPath .githooks   # gitleaks pre-commit check (install gitleaks)
npm run db:dev                        # local PostgreSQL 18 on 127.0.0.1:5434, schema applied
npm run check                         # typecheck, lint, tests, audit
npm run dev                           # web on http://localhost:3041
```

## License

[AGPL-3.0](LICENSE). If you run a modified noergo as a network service, you must offer its
source to its users. The noergo name and logo are not covered by the license: see
[brand/TRADEMARK.md](brand/TRADEMARK.md).
