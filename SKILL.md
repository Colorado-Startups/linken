---
name: linken
description: Publish, reply, triage inbox, clean up connections, grow allies, steward groups, run Company Pages, and play Lightbringer's Codex on LinkedIn across 13+ documented MCP host integrations behind your human Publish gate.
---

# Linken: LinkedIn MCP Entrypoint

Linken is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so check its work before anything posts ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)).

Linken exposes MCP tools, 8 workflow skills, and the Lightbringer's Realm HUD (`node src/cli.ts ui` in a source checkout or `linken ui` after package installation) over standard stdio (`node /absolute/path/to/linken/src/cli.ts` in a checkout, or `npx -y @colorado-startups/linken` only after scoped package publication) and remote Streamable HTTP (`server.json` -> `io.github.Colorado-Startups/linken`). Every post, comment, and media upload waits for your explicit click in the approval dialog.

```mermaid
flowchart LR
  S["linken_status"] --> K["Pick a Workflow Skill"]
  K --> G["LINKEN_GATES + Pace Caps + Halt Check"]
  G --> H{"Human Publish Click"}
  H -->|Approved| L["LinkedIn REST API"]
  H -->|Cancelled| X["Nothing Sent"]
```

## Eight Workflow Skills (`skills/` & `.agents/skills/`)

| Skill | Focus | Key Tools |
| --- | --- | --- |
| `linken-post` | Draft, score (`post_analyze`), and publish text, image, or PDF carousels | `linken_status`, `post_analyze`, `post_publish`, `comment_create` |
| `linken-inbox` | Triage waiting messages from your export and open approved replies | `archive_load`, `inbox_next`, `reply_open`, `inbox_mark` |
| `linken-replies` | Answer thread comments as a queued board with Golden Hour bonuses | `replies_sync`, `replies_add`, `replies_next`, `comment_create`, `replies_mark` |
| `linken-cleanup` | Prune off-mission connections safely from your export with live checks | `connections_next`, `connections_check`, `connections_mark`, `connections_summary` |
| `linken-grow` | Surface warm, mission-aligned allies from `Connections.csv` and `messages.csv` | `people_suggest`, `people_mark` |
| `linken-groups` | Review group join requests and members locally within pace caps | `groups_list`, `groups_check`, `groups_mark` |
| `linken-company` | Manage Company Pages in Terms-safe guided or API mode behind Publish | `company_list`, `company_draft_analyze`, `company_post_publish`, `company_comments_next`, `company_analytics_sync` |
| `linken-play` | Play Lightbringer's Codex RPG quests, Top Voice radar, and 60s guides | `game_state`, `game_act`, `game_guide`, `game_topvoice`, `game_quests` |

## 13+ Documented AI Platforms (`src/hosts.ts` & `docs/setup-hosts.md`)

| Platform | Transport / Config | Notes |
| --- | --- | --- |
| **Claude Desktop** (Chat, Cowork, Code) | `claude_desktop_config.json`, `.mcpb`, or `/plugin install` | Streamable HTTP OAuth or stdio |
| **OpenAI** (ChatGPT Connectors & Codex CLI/Desktop) | `~/.codex/config.toml` (`mcp_servers.linken`) or ChatGPT Connectors | `codex mcp add linken -- npx -y @colorado-startups/linken` |
| **xAI** (Grok Build) | `~/.grok/mcp.json` (`mcpServers.linken`) | `grok mcp add linken -- npx -y @colorado-startups/linken` |
| **Antigravity / Gemini** | `~/.gemini/config/mcp_config.json` (`mcpServers.linken`) | `agy mcp add linken -- npx -y @colorado-startups/linken` |
| **Microsoft 365 Copilot / GitHub Copilot** | Teams Dev Portal `.zip` or `.vscode/mcp.json` | OAuth + derived secret or stdio |
| **Devin Desktop / CLI** | `~/.config/devin/mcp_config.json` (`mcpServers.linken`) | `devin mcp add -s user linken -- npx -y @colorado-startups/linken` |
| **Cursor** | `~/.cursor/mcp.json` or `.cursor-plugin/plugin.json` | Streamable HTTP or stdio |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` (`mcpServers.linken`) | `serverUrl` remote or stdio |
| **Zed Desktop** | `~/.config/zed/settings.json` (`context_servers.linken`) | Omit `headers` for remote OAuth |
| **OpenCode Desktop / CLI** | `~/.config/opencode/opencode.json` (`mcp.linken`) | Uses `environment`, never `env` |
| **Goose Desktop / CLI** | `~/.config/goose/config.yaml` (`extensions.linken`) | `goose://extension` deeplink + `uri:` |
| **Ollama / Open WebUI** | `~/.ollama/mcp_config.json` (`ollmcp`) or Open WebUI External Tools | Local open-weight models |
| **LM Studio / AnythingLLM** | `~/.lmstudio/mcp.json` or `anythingllm_mcp_servers.json` | Local open-weight models |

Documented platform coverage means configuration recipes plus schema and MCP `initialize` handshake checks. It is not a claim that every host, operating system, and buyer environment combination has run end to end.

## Security & Platform Policy

- Keep `LINKEDIN_ACCESS_TOKEN` out of the MCP server environment; supply it only via `LINKEN_HELPER_CMD` or `LINKEN_HOST`.
- Rehearse any workflow first with `LINKEN_DRY_RUN=1` before making live calls.
- Per project privacy policy, Linken excludes China-hosted AI platforms (`DeepSeek`, `Qwen`, `Kimi / Moonshot`, `Zhipu / GLM`, `MiniMax`, `Baidu`, `Alibaba`, `Tencent`, `ByteDance`).
