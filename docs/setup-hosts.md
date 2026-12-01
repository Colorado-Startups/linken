# Add Linken to your AI host

Step 7 of [Set up Linken](setup.md). Linken speaks standard stdio MCP (`npx linken` or `node src/cli.ts`), exposes standard `.agents/skills/` directories, and runs cleanly across desktop clients and open-weight model runners.

```mermaid
flowchart LR
  H[Antigravity / Claude / OpenCode / Zed / Ollama / Goose / Copilot / Harvey] -->|stdio MCP| S[linken CLI]
  S -->|LINKEN_HELPER_CMD| T[Trusted helper + Keychain]
  T --> L[LinkedIn API]
```

## Supported Hosts

| Host | Config file / mechanism | Skills discovery & notes |
| --- | --- | --- |
| Antigravity (Gemini) | `~/.gemini/config/mcp_config.json` (`mcpServers.linken`) | Auto-discovers `.agents/skills/linken-*/SKILL.md`. |
| Claude Desktop (Chat, Cowork, Code) | `claude_desktop_config.json` or `.mcp.json` or `/plugin install linken --marketplace Colorado-Startups/linken` | Plugin or MCP `skills/list` across Chat, Cowork, and Code. |
| OpenCode Desktop & Open-Weight | `opencode.json` (`mcp.linken`, local command array) | Auto-discovers `.agents/skills/linken-*/SKILL.md`; pairs with open-weight models. |
| Zed Desktop | `~/.config/zed/settings.json` (`context_servers.linken`) | MCP `skills/list` + `.agents/skills/`. |
| Ollama Desktop | Standard MCP stdio connector / `mcphost` | Connects local open-weight models cleanly via stdio MCP (`#195`). |
| Goose Desktop | `~/.config/goose/config.yaml` (`extensions.linken` stdio) | `.agents/skills/` + MCP `skills/list`. |
| Microsoft Copilot & Harvey | Standard MCP stdio / enterprise legal workspace connector | Connectable via standard MCP without embedded vendor keys (`#195`). |

Linken intentionally skips dedicated integrations for OpenAI/ChatGPT and xAI/Grok, focusing on open-weight desktop apps, Gemini/Antigravity, Claude Desktop/Cowork, and standard enterprise MCP hosts.

## Standard MCP Server Entry

Use the installed `linken-linkedin` path (`~/.local/bin/linken-linkedin` for default `./install.sh`, or `/usr/local/bin/linken-linkedin` for `--hardened`).

```json
{
  "mcpServers": {
    "linken": {
      "command": "npx",
      "args": ["linken"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

Or invoke directly from a local clone without `npx`, or open the local Linken 3D Studio HUD (`npx linken ui` -> `http://127.0.0.1:4173`):

```json
{
  "mcpServers": {
    "linken": {
      "command": "node",
      "args": ["/absolute/path/to/linken/src/cli.ts"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec $HOME/.local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

## Ollama Desktop, Microsoft Copilot & Harvey Recipes

| Client / Workflow | How to Connect Linken | Notes |
| --- | --- | --- |
| **Ollama Desktop** (Open-Weight) | Configure `~/.ollama/mcp_config.json` (or `mcphost`) with the standard `mcpServers.linken` entry below so local open-weight models read `.agents/skills/` with zero cloud LLM keys. | Auto-detected by Linken Pro `--all-hosts`. |
| **Microsoft Copilot** | Register Linken as a local stdio MCP server (`npx linken`) in Copilot's MCP server configuration. | Keeps Keychain tokens isolated in `linken-linkedin`. |
| **Harvey** (Enterprise Legal) | Attach Linken as a local stdio MCP server (`mcpServers.linken`) inside Harvey's workspace MCP settings with `LINKEN_DRY_RUN=1` during dry runs. | Every live send still requires clicking Publish in the approval dialog. |

```json
{
  "mcpServers": {
    "linken": {
      "command": "npx",
      "args": ["-y", "linken"],
      "env": {
        "LINKEN_HELPER_CMD": "[\"/bin/sh\",\"-c\",\"LINKEDIN_ACCESS_TOKEN=\\\"$(/usr/bin/security find-generic-password -s linken-linkedin -w)\\\" exec /usr/local/bin/linken-linkedin\"]"
      }
    }
  }
}
```

## Environment & Optional Files

| Variable | Needed | Meaning |
| --- | --- | --- |
| `LINKEN_HELPER_CMD` | Yes, for live calls | JSON array that starts the trusted helper with the token |
| `LINKEN_HOME` | No | Data folder, default `~/.linken` |
| `LINKEN_DRY_RUN` | No | `1` sends no network calls and writes no ledger line |
| `LINKEN_GATES` | No | Commands run before writes; return exit `2` to block or JSON `{ "warning": "..." }` / `hookSpecificOutput.additionalContext` to warn |
| `LINKEN_GATE_TOOL_PREFIX` | No | Prefix passed to gates before the tool name, default `mcp__linken__` |
| `LINKEN_MCP_SKILLS` | No | `0` disables MCP `skills/list` when your host already loads `.agents/skills/` directly |

| Optional file | Meaning |
| --- | --- |
| `voice.md` in `~/.linken` | Your writing voice guide returned by `linken_status` |
| `mission.json` in `~/.linken` | Your `company`, `mission`, `vision`, `products`, and `keywords` used by `post_analyze`, `comment_analyze`, `inbox_next`, and `people_suggest` |

The token goes Keychain -> trusted helper, never into the Linken server. Setting `LINKEDIN_ACCESS_TOKEN` in the server's environment causes every call to return a tool error.
