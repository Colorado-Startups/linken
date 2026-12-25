# AI App MCP Pairing

Run your own open-weight model on Cloudflare paired with Linken's docs, or connect AI apps you already use (like Hermes, OpenCode, and Devin) over one shared MCP endpoint, `SKILL.md`, and Official MCP Registry metadata (`io.github.Colorado-Startups/linken`). Only you see your data.

Recipes live in `src/hosts.ts` and [`docs/setup-hosts.md`](https://github.com/Colorado-Startups/linken/blob/main/docs/setup-hosts.md). Coverage is recipe and schema proof plus handshake checks, not end-to-end buyer testing on every physical host and OS.

```mermaid
flowchart LR
  Clients["Cloudflare Open-Weight Model & AI Apps"] -->|Local stdio| Stdio["Source: node src/cli.ts / installed: linken (src/cli.ts)"]
  Clients -->|Universal bundle| Pkg["dist/linken-v1.6.1.mcpb + dist/linken-plugin/"]
  Clients -->|Remote Streamable HTTP + OAuth| Remote["HTTPS /mcp Endpoint"]
  Registry["Registry metadata (server.json + mcpName)"] -.->|declares identity, not registration| Stdio
  Stdio -->|LINKEN_HELPER_CMD| Helper["Trusted Helper + Keychain / Linux Secret Service"]
  Remote --> Helper
  Pkg --> Stdio
```

## Package, Registry & Bundle Identity (`v1.6.1` released; `v1.5.2` and `v1.6.0` remain unchanged)

Metadata in source is not npm publication or Official MCP Registry registration. The scoped `npx -y @colorado-startups/linken` command form applies only after the exact published version is verified; until then use the source checkout (`node /absolute/path/to/linken/src/cli.ts`) or an installed package (`linken`) per the [canonical README](https://github.com/Colorado-Startups/linken/blob/main/README.md) and [`docs/setup-hosts.md`](https://github.com/Colorado-Startups/linken/blob/main/docs/setup-hosts.md).

| Artifact | Value / Path | Role |
| --- | --- | --- |
| npm Package metadata | `@colorado-startups/linken` (`Node >= 26`, `bin.linken = ./dist/cli.js`) | Scoped package identity declared in `package.json`; publication not claimed |
| Registry `mcpName` | `io.github.Colorado-Startups/linken` (`server.json` `$schema` `2025-12-11`) | Declared registry identity metadata; registration not claimed |
| Canonical `SKILL.md` | Root `SKILL.md` (`linken`) + `8` workflow skills + MCP `skills/list` | Cross-host entrypoint (`LINKEN_MCP_SKILLS=0` disables MCP skill serving) |
| Desktop Extension | `linken-v1.6.1.mcpb` (`manifest.json` `0.3`, `104` files, `94,609` B `icon.png`) | One-click Claude Desktop extension attached to Release `v1.6.1` with `plugin/run.sh`, `src/`, `skills/` |
| Universal Plugin | `dist/linken-plugin/` (`plugin.json`, `mcp.json`, `server.json`, `.claude-plugin/`, `.cursor-plugin/`, `8` skills) | Agent Plugins `1.0.0` bundle; `tools/build-plugin-bundle.ts` strips `AGENTS.md`, `CLAUDE.md`, `.git`, `node_modules` (`#224`) |

## Documented AI App Configs

The canonical, current host config matrix with exact JSON/TOML/YAML recipes and per-host CLI commands lives in [`docs/setup-hosts.md`](https://github.com/Colorado-Startups/linken/blob/main/docs/setup-hosts.md); the recipes themselves are generated from `src/hosts.ts`. This wiki keeps only the platform overview so the two never drift.

| Platform family | Config mechanism |
| --- | --- |
| **Cloudflare Workers AI** (open-weight model + Linken docs) | Your own Cloudflare Worker + `/mcp` |
| **Claude Desktop** (Chat, Cowork, Code) | `claude_desktop_config.json` / `.mcpb` / marketplace plugin |
| **OpenAI** (ChatGPT Connectors & Codex) | `~/.codex/config.toml` |
| **xAI** (Grok Build) | `~/.grok/mcp.json` |
| **Antigravity / Gemini** | `~/.gemini/config/mcp_config.json` |
| **Microsoft 365 Copilot / GitHub Copilot** | Teams Dev Portal / `.vscode/mcp.json` |
| **Devin Desktop / CLI** | `~/.config/devin/mcp_config.json` |
| **Cursor** | `~/.cursor/mcp.json` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` |
| **Zed Desktop** | `~/.config/zed/settings.json` |
| **OpenCode Desktop / CLI** | `~/.config/opencode/opencode.json` |
| **Goose Desktop / CLI** | `~/.config/goose/config.yaml` |
| **Ollama / Open WebUI** | `~/.ollama/mcp_config.json` |
| **LM Studio** | `~/.lmstudio/mcp.json` |
| **Hermes Desktop** | `~/.hermes/config.yaml` |
| **OpenClaw Desktop** | `~/.openclaw/openclaw.json` |
| **Jan Desktop** | `~/jan/settings/mcp_config.json` |
| **AnythingLLM** | `~/.config/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json` |

Source `main` pins `@colorado-startups/character-kit@1.7.0` (`#326`), yielding `17` non-portal host recipes in `src/hosts.ts` with all `9` China-hosted platforms excluded via `EXCLUDED_AI_PLATFORMS`.

Every post, comment, and media upload in every host still waits for the explicit human Publish approval; host pairing never bypasses that gate.

## Data Isolation & Supported-App Policy

Only you see your data. Your tokens, exports, and drafts stay on your own accounts and machine.

| Control | Enforcement |
| --- | --- |
| Supported-app allow-list | `src/hosts.ts` (`EXCLUDED_AI_PLATFORMS`) keeps unsupported third-party platforms out of generated recipes and connector templates |
| Token & rehearsal isolation | `LINKEDIN_ACCESS_TOKEN` forbidden in MCP server env (`refuseToken`); supply token only via `LINKEN_HELPER_CMD` (`linken-token --read`) or `LINKEN_HOST`, and test flows with `LINKEN_DRY_RUN=1` |
