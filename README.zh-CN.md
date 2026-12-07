<p align="center"><img src="brand/svg/noergo-horizontal.svg" alt="noergo" width="300"></p>

<p align="center"><b>你的 AI 智能体的白板。</b><br>
和 ChatGPT、Claude 或 Grok 说话，看思维导图自己画出来。</p>

<p align="center">
<a href="https://noergo.com/zh">noergo.com</a> ·
<a href="https://noergo.com/zh/demo">在线演示</a> ·
<a href="docs/mcp-clients.md">连接智能体</a> ·
<a href="docs/self-hosting.md">自己部署</a> ·
<a href="README.md">English</a> ·
<a href="README.pt-BR.md">Português</a>
</p>

<p align="center">
<a href="https://github.com/nhkameda/noergo/releases"><img src="https://img.shields.io/github/v/release/nhkameda/noergo?label=release" alt="最新版本"></a>
<a href="https://github.com/nhkameda/noergo/actions/workflows/ci.yml"><img src="https://github.com/nhkameda/noergo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/nhkameda/noergo" alt="许可证：AGPL-3.0"></a>
</p>

<p align="center"><a href="https://noergo.com/zh/demo"><img src="docs/img/map-zh.gif" alt="名为“办一份周刊”的思维导图在屏幕上长出来：智能体写下每个点子，五个分支、五种颜色从中心伸展开" width="920"></a></p>

<p align="center"><sub>录自真实应用，智能体正通过 MCP 写入。<a href="https://noergo.com/zh/demo">打开这张导图</a> · <a href="https://noergo.com/assets/filme/noergo-zh.mp4">看 37 秒的视频</a>（有声音）</sub></p>

## 这是什么

你和平时在用的助手边说边想，noergo 负责把想到的东西留下来：助手往你打开的想法里添点子，
把每个点子挂在它的来处，你说着话，导图就在屏幕上长出来。

一个**想法**就是你正在琢磨的一件事：一次旅行、一次发布、一本书。它的点子有三种看法，
内容是同一份。

| 列 | 卡片 | 思维导图 |
|---|---|---|
| <img src="docs/img/columns-zh.png" alt="列视图中的白板：四个彩色的列，每个点子是一张卡片" width="290"> | <img src="docs/img/cards-zh.png" alt="同一块白板的卡片视图：四张带封面的卡片" width="290"> | <img src="docs/img/mindmap-zh.png" alt="想法“办一份周刊”的思维导图" width="290"> |
| 每个想法是一列，每个点子是一张可以拖动的卡片。 | 每个想法是一张带封面和颜色的卡片。 | 想法在中间，点子向四周分出枝来。 |

智能体写下的内容都署着它的名字，到达时会高亮显示。智能体不会彻底删除任何东西：它移除的
内容在回收站里保留 30 天，随时可以恢复；它每次修改点子之前的文字都会存进“历史版本”，可以查看和恢复。

## 一分钟连接你的智能体

noergo 是一个远程 [MCP](https://modelcontextprotocol.io) 服务器。托管实例的地址是：

```
https://noergo.com/mcp
```

| 助手 | 怎么连 |
|---|---|
| Claude | [添加到 Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=https%3A%2F%2Fnoergo.com%2Fmcp)：连接器窗口打开时已经填好 |
| Claude Code | `claude mcp add --transport http noergo https://noergo.com/mcp`，然后 `/mcp` |
| ChatGPT | Plugins → + → Add custom MCP server。仅 Business、Enterprise 和 Edu；Pro 只能读取 |
| Grok | grok.com/connectors → New Connector → Custom |
| Grok Build、VS Code、Antigravity、Gemini | 各自一次点击或一条命令，见[智能体页面](https://noergo.com/zh/agents) |

编程智能体也可以把 noergo 装成插件，里面带三个画思维导图的技能：
[nhkameda/noergo-plugin](https://github.com/nhkameda/noergo-plugin)（Claude Code、Codex、Gemini CLI）。
服务器已收录在官方 MCP 注册表中，名称是 `com.noergo/noergo`。

助手会自己通过 OAuth 2.1 登录。你在 noergo 的授权页面上确认，可以把这次连接设为只读，
也可以随时断开。然后打开一个想法，对它说：

> 在 noergo 里新建一个想法，叫“办一份周刊”，把导图搭出来：写给谁、前五期、节奏、去哪里说。

[docs/mcp-clients.md](docs/mcp-clients.md)（英文）列出了全部工具，以及各家助手在
2026 年 12 月 7 日的文档里写明支持什么。

## 自己部署

一个 Docker 镜像，加上 PostgreSQL 18。自己部署的实例功能齐全：noergo 没有套餐，也不收费。

```sh
git clone https://github.com/nhkameda/noergo.git && cd noergo
cp docker/.env.example docker/.env      # 填好；每个密钥：openssl rand -hex 32
docker compose -f docker/compose.yml --env-file docker/.env --profile caddy up -d
```

用你写在 `NOERGO_ADMIN_EMAILS` 里的邮箱登录。在你到管理页面放开之前，别人不能注册；谁可以
连接智能体、每个账号能存多少，也在那里决定。[部署指南](docs/self-hosting.md) ·
[配置说明](docs/configuration.md)（英文）

## 怎么做的

- **TypeScript，一个仓库**：一个 Next.js 应用，一个自带 OAuth 2.1 授权服务器的 MCP
  服务器，一个 worker，再加 PostgreSQL 18。不需要运行别的服务。
- **账号之间有两道墙**：每条查询都按工作区过滤；数据库里强制启用行级安全，缺少上下文时
  一律拒绝。
- **实时**：每次改动按提交顺序拿到一个序号，通过 Server-Sent Events 送到每一个打开的
  屏幕。离线时的修改先留在浏览器里，恢复连接后发出。
- **公开**：[CLAUDE.md](CLAUDE.md) 记录代码里看不出来的规则，
  [docs/architecture.md](docs/architecture.md) 是整体结构。代码在 AI 辅助下编写
  （Claude Code），由维护者审查；每次改动都要通过类型检查、单元测试、Playwright
  端到端测试、CodeQL 和密钥扫描。

## 名字

希腊语的 *noos*（心智）加 *ergon*（工作）：心智的工作。

## 现状

2026 年 10 月起在 noergo.com 上线，已发布
[v0.1.0](https://github.com/nhkameda/noergo/releases)：看板，想法的列、卡片和思维导图
三种视图，图片，链接分享，多设备实时同步，以及通过 MCP 接入的智能体。

接下来：直接画在聊天窗口里的思维导图（MCP Apps）、看板模板、导出和导入
（Markdown、PNG、SVG）、可安装的应用。

## 参与贡献

noergo 靠使用者的想法成长。

- **想法和问题**：到 [Discussions](https://github.com/nhkameda/noergo/discussions)。
  得到关注的想法会变成 issue。
- **缺陷**：到 [Issues](https://github.com/nhkameda/noergo/issues)。
- **代码和翻译**：先读 [CONTRIBUTING.md](CONTRIBUTING.md)；小的 pull request，带测试，
  覆盖三种语言，并签署 DCO。
- **安全漏洞**：请私下报告，不要开 issue；见 [SECURITY.md](SECURITY.md)。

所有参与者都遵守[行为准则](CODE_OF_CONDUCT.md)。

## 开发

环境要求：Node.js 22、PostgreSQL 18（Homebrew 的 `postgresql@18`，或设置 `PG_BIN`）。

```sh
npm install
git config core.hooksPath .githooks   # 提交前用 gitleaks 检查密钥
npm run db:dev                        # 本地 PostgreSQL 18，127.0.0.1:5434，已建好 schema
npm run check                         # 类型检查、lint、测试、审计
npm run dev                           # web 在 http://localhost:3041
```

## 许可证

[AGPL-3.0](LICENSE)。如果你把修改过的 noergo 作为网络服务运行，必须向它的用户提供源代码。
noergo 的名称和标志不在许可范围内：见 [brand/TRADEMARK.md](brand/TRADEMARK.md)。
