<p align="center"><img src="brand/svg/noergo-horizontal.svg" alt="noergo" width="300"></p>

<p align="center"><b>O quadro branco dos seus agentes de IA.</b><br>
Fale com o ChatGPT, o Claude ou o Grok e veja o mapa mental se desenhar.</p>

<p align="center">
<a href="https://noergo.com">noergo.com</a> ·
<a href="https://noergo.com/pt/demo">Demonstração ao vivo</a> ·
<a href="docs/mcp-clients.md">Conectar um agente</a> ·
<a href="docs/self-hosting.md">Hospedar o seu</a> ·
<a href="README.md">English</a> ·
<a href="README.zh-CN.md">中文</a>
</p>

<p align="center">
<a href="https://github.com/nhkameda/noergo/releases"><img src="https://img.shields.io/github/v/release/nhkameda/noergo?label=release" alt="Última versão"></a>
<a href="https://github.com/nhkameda/noergo/actions/workflows/ci.yml"><img src="https://github.com/nhkameda/noergo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/nhkameda/noergo" alt="Licença: AGPL-3.0"></a>
</p>

<p align="center"><a href="https://noergo.com/pt/demo"><img src="docs/img/map-pt.gif" alt="Um mapa mental chamado “Lançar a newsletter” crescendo na tela: um agente escreve cada ideia e cinco ramos em cinco cores saem do centro" width="920"></a></p>

<p align="center"><sub>Gravado no app de verdade, enquanto um agente escreve pelo MCP. <a href="https://noergo.com/pt/demo">Abra este mapa</a> · <a href="https://noergo.com/assets/filme/noergo-pt.mp4">Veja o vídeo de 36 segundos</a> (com som)</sub></p>

## O que é

Você pensa em voz alta com o assistente que já usa. O noergo é onde esse raciocínio fica: o
assistente acrescenta ideias ao pensamento que está aberto, pendura cada uma na ideia de que
ela nasceu, e o mapa cresce na sua tela enquanto você fala.

Um **pensamento** é qualquer coisa que você está resolvendo: uma viagem, um lançamento, um
livro. Dá para olhar as ideias dele de três jeitos, e o conteúdo é o mesmo nos três.

| Colunas | Cards | Mapa mental |
|---|---|---|
| <img src="docs/img/columns-pt.png" alt="O quadro em Colunas: quatro colunas coloridas, cada ideia num card" width="290"> | <img src="docs/img/cards-pt.png" alt="O mesmo quadro em Cards: quatro cartões com as suas capas" width="290"> | <img src="docs/img/mindmap-pt.png" alt="O pensamento “Lançar a newsletter” em mapa mental" width="290"> |
| Cada pensamento é uma coluna e cada ideia, um card de arrastar. | Cada pensamento é um cartão com capa e cor. | O pensamento fica no meio e as ideias saem dele em ramos. |

O que um agente escreve leva o nome dele e aparece destacado na hora em que chega. Agente
nenhum apaga de vez: o que ele remove fica 30 dias na Lixeira, de onde você restaura, e antes
de cada edição dele o texto da ideia fica guardado em Versões anteriores, para ler e restaurar.

## Conecte seu agente em um minuto

O noergo é um servidor [MCP](https://modelcontextprotocol.io) remoto. Na instância hospedada
o endereço é:

```
https://noergo.com/mcp
```

| Assistente | Como |
|---|---|
| Claude | [Adicionar ao Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&connectorUrl=https%3A%2F%2Fnoergo.com%2Fmcp): a janela do conector abre preenchida |
| Claude Code | `claude mcp add --transport http noergo https://noergo.com/mcp`, depois `/mcp` |
| ChatGPT | Plugins → + → Add custom MCP server. Business, Enterprise e Edu; no Pro, só leitura |
| Grok | grok.com/connectors → New Connector → Custom |
| Grok Build, VS Code, Antigravity, Gemini | Um clique ou um comando cada, na [página Agentes](https://noergo.com/pt/agents) |

Agentes de código também instalam o noergo como plugin, que traz três skills de mapa mental:
[nhkameda/noergo-plugin](https://github.com/nhkameda/noergo-plugin) (Claude Code, Codex, Gemini CLI).
O servidor está no registro oficial MCP como `com.noergo/noergo`.

O assistente entra sozinho por OAuth 2.1. Você aprova na tela de consentimento do noergo,
onde dá para deixar a conexão só leitura, e pode encerrá-la quando quiser. Depois abra um
pensamento e diga algo como:

> Crie no noergo um pensamento chamado "Lançar a newsletter" e monte o mapa: para quem é,
> as cinco primeiras edições, o ritmo, onde contar.

O [docs/mcp-clients.md](docs/mcp-clients.md) (em inglês) traz as ferramentas e o que cada
assistente aceita, conforme a documentação de cada um em 7 de dezembro de 2026.

## Hospede o seu

Uma imagem Docker e PostgreSQL 18. A instância própria tem todos os recursos: o noergo não
tem planos nem nada a pagar.

```sh
git clone https://github.com/nhkameda/noergo.git && cd noergo
cp docker/.env.example docker/.env      # preencha; cada segredo: openssl rand -hex 32
docker compose -f docker/compose.yml --env-file docker/.env --profile caddy up -d
```

Entre com o endereço que você pôs em `NOERGO_ADMIN_EMAILS`. Ninguém mais cria conta até você
liberar na página de administração, que também decide quem pode conectar agentes e quanto
cada conta pode guardar. [Guia de hospedagem](docs/self-hosting.md) ·
[Configuração](docs/configuration.md) (em inglês)

## Como é feito

- **TypeScript, num repositório só**: um app Next.js, um servidor MCP que é o próprio
  servidor de autorização OAuth 2.1, um worker e PostgreSQL 18. Nenhum outro serviço para rodar.
- **Duas paredes entre as contas**: toda consulta filtra pelo espaço de trabalho, e a
  segurança por linha é forçada no banco e nega quando falta contexto.
- **Ao vivo**: cada mudança recebe um número de sequência na ordem do commit e chega a toda
  tela aberta por Server-Sent Events. O que se edita sem conexão espera no navegador e segue
  quando ela volta.
- **Às claras**: o [CLAUDE.md](CLAUDE.md) guarda as regras que não aparecem no código, e o
  [docs/architecture.md](docs/architecture.md), o mapa. O código é escrito com assistência
  de IA (Claude Code) e revisado pelo mantenedor; toda mudança passa por checagem de tipos,
  testes unitários, testes de ponta a ponta com Playwright, CodeQL e varredura de segredos.

## O nome

*Noos* (mente) e *ergon* (trabalho), do grego: o trabalho da mente.

## Situação

No ar no noergo.com desde outubro de 2026 e publicado como
[v0.1.0](https://github.com/nhkameda/noergo/releases): quadros, pensamentos em colunas, cards
e mapas mentais, imagens, compartilhamento por link, sincronização ao vivo entre aparelhos e
agentes via MCP.

A seguir: o mapa mental desenhado dentro do próprio chat (MCP Apps), modelos de quadro,
exportar e importar (Markdown, PNG, SVG), app instalável.

## Contribua

O noergo cresce com as ideias de quem o usa.

- **Ideias e dúvidas**: nas [Discussions](https://github.com/nhkameda/noergo/discussions).
  Uma ideia que junta interesse vira issue.
- **Falhas**: nas [Issues](https://github.com/nhkameda/noergo/issues).
- **Código e traduções**: leia o [CONTRIBUTING.md](CONTRIBUTING.md); pull requests pequenos,
  com testes, nos três idiomas e assinados (DCO).
- **Vulnerabilidades**: em privado, nunca numa issue; veja o [SECURITY.md](SECURITY.md).

Quem participa segue o [Código de Conduta](CODE_OF_CONDUCT.md).

## Desenvolvimento

Requisitos: Node.js 22, PostgreSQL 18 (`postgresql@18` do Homebrew, ou defina `PG_BIN`).

```sh
npm install
git config core.hooksPath .githooks   # checagem de segredos (gitleaks) antes do commit
npm run db:dev                        # PostgreSQL 18 local em 127.0.0.1:5434, com o schema
npm run check                         # tipos, lint, testes, auditoria
npm run dev                           # web em http://localhost:3041
```

## Licença

[AGPL-3.0](LICENSE). Quem roda um noergo modificado como serviço de rede precisa oferecer o
código-fonte aos seus usuários. O nome e o logo do noergo não fazem parte da licença: veja o
[brand/TRADEMARK.md](brand/TRADEMARK.md).
