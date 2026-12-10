# Add Linken to your AI host

Step 7 of [Set up Linken](setup.md). Linken speaks standard MCP over stdio (`npx -y linken` or `node src/cli.ts`) and remote Streamable HTTP (`<URL>`), exposes `.agents/skills/` plus MCP `skills/list`, and runs cleanly across eight verified December 2026 hosts (`src/hosts.ts`).

```mermaid
flowchart LR
  H["Devin / Claude / Antigravity / Zed / OpenCode / Goose / Ollama / M365 Copilot"] -->|stdio MCP| S["npx -y linken (src/cli.ts)"]
  H -->|HTTPS MCP + OAuth| W["Remote Linken MCP URL"]
  S -->|LINKEN_HELPER_CMD| T["Trusted helper + Keychain"]
  S -->|LINKEN_HOST socket| A["Desktop app: token + Publish window"]
  T --> L["LinkedIn API (human Publish gate)"]
  A --> L
  W --> L
```

## 8 Verified Hosts (December 2026)

| Host | Config file / mechanism | Remote OAuth / HTTP | Local stdio (`npx -y linken`) | Skills discovery |
| --- | --- | --- | --- | --- |
| **Devin Desktop / CLI** | `~/.config/devin/mcp_config.json` (`mcpServers.linken`) | `devin mcp add -s user linken <URL>` | `devin mcp add -s user linken -- npx -y linken` | MCP `skills/list` + `.agents/skills/` |
| **Claude Desktop** (Chat, Cowork, Code) | `claude_desktop_config.json` / `.mcp.json` | Customize -> Connectors -> Add custom connector | `/plugin install linken --marketplace Colorado-Startups/linken` | Plugin skills or MCP `skills/list` |
| **Antigravity / Gemini** | `~/.gemini/config/mcp_config.json` (`mcpServers.linken`) | `agy mcp add --type http linken <URL>` | `agy mcp add linken -- npx -y linken` | Auto-discovers `.agents/skills/linken-*/SKILL.md` |
| **Zed Desktop** | `~/.config/zed/settings.json` (`context_servers.linken`) | `{ "url": "<URL>" }` (omit `headers` for OAuth) | `{ "command": "npx", "args": ["-y", "linken"] }` | MCP `skills/list` + `.agents/skills/` |
| **OpenCode Desktop / CLI** | `~/.config/opencode/opencode.json` (`mcp.linken` + `environment`) | `opencode mcp add --global --url <URL> linken` | `opencode mcp add --global linken -- npx -y linken` | Auto-discovers `.agents/skills/linken-*/SKILL.md` |
| **Goose Desktop / CLI** | `~/.config/goose/config.yaml` (`extensions.linken`) | `goose://extension?url=...&type=streamable_http&id=linken&name=Linken` + `uri:` | `type: stdio`, `cmd: npx`, `args: ["-y", "linken"]` | `.agents/skills/` + MCP `skills/list` |
| **Ollama Desktop / Ollama** (`ollmcp`, OpenCode, Goose) | `~/.ollama/mcp_config.json` (`mcpServers.linken`) | `ollmcp mcp add --transport http linken <URL>` | `ollmcp mcp add linken -- npx -y linken` | `.agents/skills/` + MCP `skills/list` |
| **Microsoft 365 Copilot** (Microsoft Copilot) | Teams Dev Portal / Copilot MCP settings | Teams Dev Portal OAuth + derived secret + `.zip` | Standard MCP stdio (`npx -y linken`) | MCP `skills/list` + instructions |

Linken focuses on these eight desktop, CLI, enterprise, and open-weight MCP hosts and skips dedicated integrations for other proprietary chat silos.

## Quick CLI Registration (Devin, Antigravity, OpenCode, Ollama)

```sh
# Devin Desktop / CLI
devin mcp add -s user linken https://linken.example.com/mcp
devin mcp add -s user linken -- npx -y linken

# Antigravity / Gemini
agy mcp add --type http linken https://linken.example.com/mcp
agy mcp add linken -- npx -y linken

# OpenCode Desktop / CLI
opencode mcp add --global --url https://linken.example.com/mcp linken
opencode mcp add --global linken -- npx -y linken

# Ollama (ollmcp)
ollmcp mcp add --transport http linken https://linken.example.com/mcp
ollmcp mcp add linken -- npx -y linken
```

For Claude Desktop, open **Customize -> Connectors -> Add custom connector** for remote OAuth, drag `linken-v*.mcpb` into **Settings -> Extensions**, or run `/plugin install linken --marketplace Colorado-Startups/linken` in Claude Code / Cowork. Open the local Linken 3D Studio HUD anytime with `npx linken ui` (`http://127.0.0.1:4173`).

## Universal Bundle (`.mcpb` + Agent Plugins 1.0.0)

Run `npm run bundle:plugin` to emit a self-contained universal bundle under `dist/` that packages MCP server, 7 workflow skills, HUD, and connectors together while stripping contributor `AGENTS.md` / `CLAUDE.md` rules:

| Artifact | Target Clients | Contents |
| --- | --- | --- |
| `dist/linken-v<ver>.mcpb` | Claude Desktop (one-click Extension) | `manifest.json` (v0.3), `icon.png`, `plugin/run.sh`, `src/`, `skills/` |
| `dist/linken-plugin/` | Agent Plugins 1.0.0 (`plugin.json` + `mcp.json`), Claude, Cursor, Devin, Antigravity, Zed, OpenCode, Goose, Ollama, Microsoft Copilot | `plugin.json`, `mcp.json`, `.claude-plugin/`, `.cursor-plugin/`, all 7 `skills/` |

## Standard `mcpServers.linken` JSON (Devin, Claude, Antigravity, Ollama, Microsoft Copilot)

Use the installed `linken-linkedin` path (`~/.local/bin/linken-linkedin` for default `./install.sh`, or `/usr/local/bin/linken-linkedin` for `--hardened`).

```json
{
  "mcpServers": {
    "linken": {
      "command": "npx",
      "args": ["-y", "linken"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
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
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec /usr/local/bin/linken-linkedin\"]"
      }
    }
  }
}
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
      "args": ["-y", "linken"]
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
      "command": ["npx", "-y", "linken"],
      "environment": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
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

## Microsoft 365 Copilot & Ollama Notes

| Client / Workflow | How to Connect Linken | Notes |
| --- | --- | --- |
| **Ollama Desktop** (`ollmcp` / OpenCode / Goose) | Run `ollmcp mcp add linken -- npx -y linken`, configure `~/.ollama/mcp_config.json`, or pair Ollama models via OpenCode or Goose. | Keeps open-weight inference 100% local with zero cloud LLM keys. |
| **Microsoft 365 Copilot** (Microsoft Copilot) | Register OAuth + derived client secret in Teams Dev Portal and upload the `.zip` manifest, or register stdio `npx -y linken`. | Keeps Keychain tokens isolated in `linken-linkedin`. |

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

The token goes Keychain -> trusted helper, or stays inside the desktop app, never into the Linken server. Setting `LINKEDIN_ACCESS_TOKEN` in the server's environment causes every call to return a tool error.
