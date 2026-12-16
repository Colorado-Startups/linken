# Linken spec: build

Sections 5 and 6 of the [spec](../SPEC.md).

## 5 · How it is built

```mermaid
flowchart LR
  AI[🤖 13+ documented AI host recipes] -->|stdio or /mcp| S[🧩 src/server.ts]
  S --> G[🛑 Halt, caps, gaps, LINKEN_GATES]
  G --> D{👤 Human Publish Dialog}
  D --> L[🔗 LinkedIn API]
  S --> A[📦 SQLite WAL Schema v4 + Game HUD]
  K[🔐 Platform or deployment-owner secret] --> T[trusted/] --> L
```

| Part | Where |
| --- | --- |
| Runtime | Node 26 runs `src/*.ts`, no build (`npm run bundle:plugin` emits `.mcpb` + Agent Plugins 1.0.0 under `dist/`) |
| MCP Tools | This source checkout exposes `44` tools (publishing, inbox, replies, notifications, cleanup, grow, groups, company pages, `analytics_sync`, `game_*` HUD/RPG, and `6` snapshot-history tools). Released `v1.5.2` exposed `38` tools; the snapshot-history tools are unreleased source additions |
| Your gates | `LINKEN_GATES`: your own checks run before any write |
| Word lists | `rules/rater.default.json`, your `~/.linken/rater.json` |
| Skills | `8` skills (`linken-post`, `linken-inbox`, `linken-replies`, `linken-cleanup`, `linken-grow`, `linken-groups`, `linken-company`, `linken-play`) in `.agents/skills/`, `skills/`, plugin manifests, and MCP `skills/list` |
| Game & HUD | Schema v4 SQLite (`src/state.ts`), game rules (`src/game.ts`), Top Voice Radar (`src/topvoice.ts`), and sunlit Canvas HUD (`ui/` via `node src/cli.ts ui` in a checkout or `linken ui` after package installation) |
| Tests | `tests/` (including `< 5 ms` CPU budget & HUD static-check tests), run in CI |
| Scores | [Quality page](https://colorado-startups.github.io/linken/) |

MCP features from the 2026-07-28 spec and its extensions ([Anthropic, 2026-11-24](https://claude.com/resources/articles/skills-over-mcp-tasks-and-more)):

| Feature | Linken | Why |
| --- | --- | --- |
| Skills over MCP | ✅ Served | A client that runs Linken as a plain MCP server, such as Linken App's desktop config, gets the skills too |
| Tasks | Not used | Every tool answers in seconds. A post waits only on the member's own click in the dialog |
| Elicitation | Not used for approval | A client can answer a form for the member, for example through a hook. The approval stays in the trusted helper's dialog |

Host support means documented configuration recipes plus schema and MCP `initialize` handshake coverage in the test suite. It is not a claim that every host, operating system, and buyer environment combination has run end to end. The handshake and supported protocol-version checks stay mandatory.

## 6 · Done means

| Check | Target |
| --- | --- |
| Try it with sample data | Under 2 minutes, no LinkedIn account |
| Install to first approved post | 3 steps in the [README](../README.md) |
| Posts without a click | 0 |
| Connections removed that the page showed as mattering | 0 |
| Quality page overall | 100 |
