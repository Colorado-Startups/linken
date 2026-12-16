# Add Linken to your AI host

Step 7 of [Set up Linken](setup.md). Linken (`@colorado-startups/linken`) speaks standard MCP over stdio and remote Streamable HTTP (`<URL>`), exposes `SKILL.md` plus `.agents/skills/` and MCP `skills/list`, and documents 13+ AI platforms (`src/hosts.ts`) with Official MCP Registry metadata (`server.json` + `package.json` `mcpName: "io.github.Colorado-Startups/linken"`). From a source checkout, configure `node /absolute/path/to/linken/src/cli.ts`. The command `npx -y @colorado-startups/linken` applies only after the scoped package is published and available; Linken does not claim ownership of the unscoped `linken` npm name. Platform coverage means recipe and schema proof plus MCP `initialize` handshake checks, not end-to-end buyer proof on every host and operating-system combination.

```mermaid
flowchart LR
  H["13+ AI Hosts (Claude, OpenAI, xAI, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama/Open WebUI, LM Studio/AnythingLLM)"] -->|stdio MCP| S["Linken MCP stdio (source checkout or scoped npm)"]
  H -->|HTTPS MCP + OAuth| W["Remote Linken MCP URL (streamable-http)"]
  R["Official MCP Registry metadata (server.json + mcpName)"] -.->|describes| S
  S -->|LINKEN_HELPER_CMD| T["Trusted helper + platform secret store"]
  S -->|LINKEN_HOST socket| A["Desktop app: token + Publish window"]
  T --> L["LinkedIn API (human Publish gate)"]
  A --> L
  W --> L
```

## 13+ Documented AI Platforms (`src/hosts.ts`)

| Host | Config file / mechanism | Remote OAuth / HTTP | Local stdio (`npx -y @colorado-startups/linken` after scoped publication) | Skills discovery |
| --- | --- | --- | --- | --- |
| **Claude Desktop** (Chat, Cowork, Code) | `claude_desktop_config.json` / `.mcp.json` | Customize -> Connectors -> Add custom connector | `/plugin install linken --marketplace Colorado-Startups/linken` | Plugin skills or MCP `skills/list` |
| **OpenAI** (ChatGPT Connectors & Codex CLI/Desktop) | `~/.codex/config.toml` (`mcp_servers.linken`) | ChatGPT Apps & Connectors or `codex mcp add linken --url <URL>` | `codex mcp add linken -- npx -y @colorado-startups/linken` | `.agents/skills/` + MCP `skills/list` |
| **xAI** (Grok Build) | `~/.grok/mcp.json` (`mcpServers.linken`) | `grok mcp add linken --url <URL>` | `grok mcp add linken -- npx -y @colorado-startups/linken` | MCP `skills/list` + `.agents/skills/` |
| **Antigravity / Gemini** | `~/.gemini/config/mcp_config.json` (`mcpServers.linken`) | `agy mcp add --type http linken <URL>` | `agy mcp add linken -- npx -y @colorado-startups/linken` | Auto-discovers `.agents/skills/linken-*/SKILL.md` |
| **Microsoft 365 Copilot / GitHub Copilot** | Teams Dev Portal / `.vscode/mcp.json` | Teams Dev Portal OAuth + derived secret + `.zip` | Standard MCP stdio (`npx -y @colorado-startups/linken`) | MCP `skills/list` + instructions |
| **Devin Desktop / CLI** | `~/.config/devin/mcp_config.json` (`mcpServers.linken`) | `devin mcp add -s user linken <URL>` | `devin mcp add -s user linken -- npx -y @colorado-startups/linken` | MCP `skills/list` + `.agents/skills/` |
| **Cursor** | `~/.cursor/mcp.json` / `.cursor-plugin/plugin.json` | `{ "url": "<URL>" }` in `~/.cursor/mcp.json` | `mcpServers.linken` (`npx -y @colorado-startups/linken`) | `.cursor-plugin/plugin.json` + `.agents/skills/` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` (`mcpServers.linken`) | `{ "serverUrl": "<URL>" }` | `mcpServers.linken` (`npx -y @colorado-startups/linken`) | MCP `skills/list` + `.agents/skills/` |
| **Zed Desktop** | `~/.config/zed/settings.json` (`context_servers.linken`) | `{ "url": "<URL>" }` (omit `headers` for OAuth) | `{ "command": "npx", "args": ["-y", "@colorado-startups/linken"] }` | MCP `skills/list` + `.agents/skills/` |
| **OpenCode Desktop / CLI** | `~/.config/opencode/opencode.json` (`mcp.linken` + `environment`) | `opencode mcp add --global --url <URL> linken` | `opencode mcp add --global linken -- npx -y @colorado-startups/linken` | Auto-discovers `.agents/skills/linken-*/SKILL.md` |
| **Goose Desktop / CLI** | `~/.config/goose/config.yaml` (`extensions.linken`) | `goose://extension?url=...&type=streamable_http&id=linken&name=Linken` + `uri:` | `type: stdio`, `cmd: npx`, `args: ["-y", "@colorado-startups/linken"]` | `.agents/skills/` + MCP `skills/list` |
| **Ollama / Open WebUI** (`ollmcp`, `mcpo`, OpenCode, Goose) | `~/.ollama/mcp_config.json` (`mcpServers.linken`) | `ollmcp mcp add --transport http linken <URL>` or Open WebUI HTTP | `ollmcp mcp add linken -- npx -y @colorado-startups/linken` | `.agents/skills/` + MCP `skills/list` |
| **LM Studio / AnythingLLM** | `~/.lmstudio/mcp.json` / `anythingllm_mcp_servers.json` | `{ "url": "<URL>" }` | `mcpServers.linken` (`npx -y @colorado-startups/linken`) | MCP `skills/list` + local agent skills |

In every local stdio recipe below, `npx -y @colorado-startups/linken` is the post-publication form. Before publication, use the local-clone JSON form with `node` and `/absolute/path/to/linken/src/cli.ts` instead.

### Platform Exclusion Policy

Per project security and privacy policy (`EXCLUDED_AI_PLATFORMS` in `src/hosts.ts`), Linken excludes integrations for China-hosted AI platforms: `DeepSeek`, `Qwen`, `Kimi / Moonshot`, `Zhipu / GLM`, `MiniMax`, `Baidu`, `Alibaba`, `Tencent`, and `ByteDance`.

## Official MCP Registry (`server.json` & `@colorado-startups/linken`)

| Artifact | Value | Purpose |
| --- | --- | --- |
| `package.json` `name` | `@colorado-startups/linken` | Scoped npm package identifier and post-publication `npx` entrypoint |
| `package.json` `mcpName` | `io.github.Colorado-Startups/linken` | Registry ownership metadata for the scoped npm package |
| `server.json` `$schema` | `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json` | Declares the scoped npm `stdio` package; deploy your own Worker for remote HTTP |
| Root `SKILL.md` | `linken` | Canonical entrypoint linking all 8 workflow skills and 13+ hosts |

## Quick CLI Registration After Scoped npm Publication (Codex, Grok, Antigravity, Devin, OpenCode, Ollama)

```sh
# OpenAI Codex CLI / Desktop
codex mcp add linken --url https://linken.example.com/mcp
codex mcp add linken -- npx -y @colorado-startups/linken

# xAI Grok Build
grok mcp add linken --url https://linken.example.com/mcp
grok mcp add linken -- npx -y @colorado-startups/linken

# Antigravity / Gemini
agy mcp add --type http linken https://linken.example.com/mcp
agy mcp add linken -- npx -y @colorado-startups/linken

# Devin Desktop / CLI
devin mcp add -s user linken https://linken.example.com/mcp
devin mcp add -s user linken -- npx -y @colorado-startups/linken

# OpenCode Desktop / CLI
opencode mcp add --global --url https://linken.example.com/mcp linken
opencode mcp add --global linken -- npx -y @colorado-startups/linken

# Ollama (ollmcp)
ollmcp mcp add --transport http linken https://linken.example.com/mcp
ollmcp mcp add linken -- npx -y @colorado-startups/linken
```

For Claude Desktop, open **Customize -> Connectors -> Add custom connector** for remote OAuth, drag `linken-v*.mcpb` into **Settings -> Extensions**, or run `/plugin install linken --marketplace Colorado-Startups/linken` in Claude Code / Cowork. Open the local Linken 3D Studio HUD from a checkout with `node src/cli.ts ui`, or from an installed package with `linken ui` (`http://127.0.0.1:4173`).

## Universal Bundle (`.mcpb` + Agent Plugins 1.0.0)

Run `npm run bundle:plugin` (`node tools/build-plugin-bundle.ts dist`) to emit a self-contained universal bundle under `dist/` that packages the MCP server, 8 workflow skills, HUD, and connectors while stripping contributor `AGENTS.md` / `CLAUDE.md` rules:

| Artifact | Target Clients | Contents |
| --- | --- | --- |
| `dist/linken-v<ver>.mcpb` | Claude Desktop (one-click Extension) | `manifest.json` (v0.3), `icon.png`, `plugin/run.sh`, `src/`, `skills/` |
| `dist/linken-plugin/` | Agent Plugins 1.0.0 (`plugin.json` + `mcp.json`), Claude, Cursor, Windsurf, Devin, Antigravity, Zed, OpenCode, Goose, Ollama, LM Studio, AnythingLLM, Copilot | `plugin.json`, `mcp.json`, `server.json`, `SKILL.md`, `.claude-plugin/`, `.cursor-plugin/`, all 8 `skills/` |

## Standard `mcpServers.linken` JSON After Scoped npm Publication (Claude, Grok, Antigravity, Devin, Cursor, Ollama, LM Studio, AnythingLLM, Copilot)

Use the installed `linken-linkedin` trusted-helper path (`~/.local/bin/linken-linkedin` for default `./install.sh`, or `/usr/local/bin/linken-linkedin` for `--hardened`). The examples read the token through the matching `linken-token --read`, so macOS Keychain, Linux Secret Service, and the documented chmod-600 fallback all use the same host configuration shape.

```json
{
  "mcpServers": {
    "linken": {
      "command": "npx",
      "args": ["-y", "@colorado-startups/linken"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$($HOME/.local/bin/linken-token --read)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

Or invoke directly from a local clone without `npx`:

```json
{
  "mcpServers": {
    "linken": {
      "command": "node",
      "args": ["/absolute/path/to/linken/src/cli.ts"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/local/bin/linken-token --read)\\\" exec /usr/local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

## Windsurf (`~/.codeium/windsurf/mcp_config.json`)

Windsurf uses `serverUrl` for remote Streamable HTTP or standard `command` and `args` for local stdio.

```json
{
  "mcpServers": {
    "linken": {
      "serverUrl": "https://linken.example.com/mcp"
    }
  }
}
```

## OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.linken]
command = "npx"
args = ["-y", "@colorado-startups/linken"]
```

## Zed Desktop (`~/.config/zed/settings.json`)

Zed reads `context_servers.linken`. Omit `headers` on remote entries so Zed runs OAuth cleanly.

```json
{
  "context_servers": {
    "linken": {
      "url": "https://linken.example.com/mcp"
    }
  }
}
```

```json
{
  "context_servers": {
    "linken": {
      "command": "npx",
      "args": ["-y", "@colorado-startups/linken"]
    }
  }
}
```

## OpenCode (`~/.config/opencode/opencode.json`)

OpenCode reads `mcp.linken` and `environment` (never `env`).

```json
{
  "mcp": {
    "linken": {
      "type": "remote",
      "url": "https://linken.example.com/mcp"
    }
  }
}
```

```json
{
  "mcp": {
    "linken": {
      "type": "local",
      "command": ["npx", "-y", "@colorado-startups/linken"],
      "environment": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$($HOME/.local/bin/linken-token --read)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

## Goose Desktop / CLI (`~/.config/goose/config.yaml`)

One-click remote OAuth deeplink:

```text
goose://extension?url=https%3A%2F%2Flinken.example.com%2Fmcp&type=streamable_http&id=linken&name=Linken
```

Or edit `~/.config/goose/config.yaml` directly (`uri:` for `streamable_http`, or `cmd:` + `args:` for local stdio):

```yaml
extensions:
  linken:
    name: Linken
    type: streamable_http
    uri: https://linken.example.com/mcp
    enabled: true
```

## Open WebUI, LM Studio, AnythingLLM & Copilot Notes

| Client / Workflow | How to Connect Linken | Notes |
| --- | --- | --- |
| **Ollama Desktop / Open WebUI** | Run `ollmcp mcp add linken -- npx -y @colorado-startups/linken`, configure `~/.ollama/mcp_config.json`, or register HTTP / `mcpo` in Open WebUI External Tools. | Keeps open-weight inference 100% local with zero cloud LLM keys. |
| **LM Studio / AnythingLLM** | Add `mcpServers.linken` in `~/.lmstudio/mcp.json` or AnythingLLM `anythingllm_mcp_servers.json`. | Runs local GGUF / MLX models with zero external LLM API keys. |
| **Microsoft 365 Copilot / GitHub Copilot** | Register OAuth + derived client secret in Teams Dev Portal and upload the `.zip` manifest, or configure `.vscode/mcp.json`. | Keeps tokens inside the trusted-helper or host secret boundary. |

## Environment & Optional Files

| Variable | Needed | Meaning |
| --- | --- | --- |
| `LINKEN_HELPER_CMD` | Yes, for live calls, unless `LINKEN_HOST` is set | JSON array that starts the trusted helper with the token |
| `LINKEN_HOST` | No | Local socket of a desktop app that holds the token and shows Publish: a Unix socket path, or a Windows named pipe such as `\\.\pipe\linken-host`. Wins over `LINKEN_HELPER_CMD`. One JSON line each way, documented at the top of `src/host.ts`. With `LINKEN_DRY_RUN=1` the app shows each write in its Publish window and sends nothing |
| `LINKEN_HOME` | No | Data folder, default `~/.linken` |
| `LINKEN_DRY_RUN` | No | `1` sends no network calls and writes no ledger line |
| `LINKEN_GATES` | No | Commands run before writes; return exit `2` to block or JSON `{ "warning": "..." }` / `hookSpecificOutput.additionalContext` to warn |
| `LINKEN_GATE_TOOL_PREFIX` | No | Prefix passed to gates before the tool name, default `mcp__linken__` |
| `LINKEN_MCP_SKILLS` | No | `0` disables MCP `skills/list` when your host already loads `.agents/skills/` directly |

| Optional file | Meaning |
| --- | --- |
| `voice.md` in `~/.linken` | Your writing voice guide returned by `linken_status` |
| `mission.json` in `~/.linken` | Your `company`, `mission`, `vision`, `products`, and `keywords` used by `post_analyze`, `comment_analyze`, `inbox_next`, and `people_suggest` |

The token goes from the platform secret store (macOS Keychain, Linux Secret Service, or the documented chmod-600 fallback) to the trusted helper, or stays inside the desktop app or deployment owner's secret boundary, never into the Linken server. Setting `LINKEDIN_ACCESS_TOKEN` in the server's environment causes every call to return a tool error.
