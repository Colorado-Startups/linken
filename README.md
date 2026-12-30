# Linken: The Lightbringer's Realm

<p align="center"><img src="ui/assets/art/hero-linken.png" alt="Linken hero character in stitched cobalt tunic, cap, and leather gauntlets" width="320"></p>

Host-agnostic LinkedIn MCP server, workflow skills, and local sunlit game HUD with documented recipes for 13+ AI platforms including Claude, OpenAI/Codex, xAI/Grok, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama, and LM Studio. Nothing publishes until you click Publish in your own approval dialog.

> Linken is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so check its work before anything posts ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)).

| Beacon Forge | Troll Arena | Bridge of Allies | Inbox & Notifications | Codex & Radar |
| --- | --- | --- | --- | --- |
| Score human wit, dryness, and mission fit before your click | 5-boss sparring arena with trap detection and witty replies | Rank dormant export allies with zero scraping | Triage inbox (`R/S/X/D`) and Notifications Watch (`+10 XP` done) | 6 Top Voice pillars, 6 guides, daily quests, and 13+ host setup |

```mermaid
flowchart LR
  H["13+ AI Hosts (Claude, OpenAI, xAI, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama, LM Studio)"] -->|stdio or /mcp OAuth| S["Linken MCP server + 3D Diorama HUD"]
  S -->|LINKEN_GATES + auto-XP| G["Gates + Lightbringer's Realm Engine"]
  G -->|LINKEN_HELPER_CMD| K["Trusted Helper + runtime-owner secret store"]
  K -->|Publish dialog = yes| L["LinkedIn REST API"]
```

## Release and source status

| Artifact | MCP tool surface |
|---|---|
| Released `v1.6.1` tag | `44` tools, including `6` snapshot-history tools, plus Linux Flatpak, `.deb`, and `.AppImage` verified end-to-end on Ubuntu 26.04.1 LTS and `linken-v1.6.1.mcpb` attached atomically (`12` release assets, `11/11` checksums verified; video loop poster/codec follow-up in [#339](https://github.com/Colorado-Startups/linken/issues/339)) |
| Released `v1.6.0` tag | Immutable release preserved unchanged (`.AppImage` blank-render [#336](https://github.com/Colorado-Startups/linken/issues/336) and `.mcpb` attachment [#337](https://github.com/Colorado-Startups/linken/issues/337) fixed in `v1.6.1`) |
| Released `v1.5.2` tag | `38` tools (`linken-v1.5.2.mcpb` only; preserved unchanged) |
| This source checkout | `44` tools, including `6` snapshot-history tools |

The scoped npm package is `@colorado-startups/linken`. Commands that use `npx -y @colorado-startups/linken` apply after that package is published and available; a source checkout runs `node src/cli.ts` instead. Linken does not claim ownership of the unscoped `linken` npm name.

## Try it in 2 minutes

| Step | Command |
| --- | --- |
| 1 | `npm run sample` |
| 2 | `node src/cli.ts ui` (sunlit Lightbringer's Realm HUD) or add via [docs/setup-hosts.md](docs/setup-hosts.md) |
| 3 | Call `archive_load` on `~/.linken-sample`, then `game_state`, `game_topvoice`, and `connections_summary` |

## Install

macOS or Linux with Node 26 or newer (`./install.sh` installs to `~/.local` without `sudo` and supports Homebrew, nvm, and Volta; add `sudo ./install.sh --hardened` for root-owned `/usr/local`).

| Step | Do |
| --- | --- |
| 1 | `git clone https://github.com/Colorado-Startups/linken && cd linken && npm ci && ./install.sh` |
| 2 | Create a LinkedIn app on a Page you administer, add its 2 products, generate a token, then run `linken-token`: [docs/setup.md](docs/setup.md) |
| 3 | Connect `node /absolute/path/to/linken/src/cli.ts` from this checkout (or `npx -y @colorado-startups/linken` only when the scoped package is published and available) in your MCP host and ask it to call `linken_status` |

| Learned the hard way | Do |
| --- | --- |
| Several Pages share a name | Pick the Page by its URL before saving your LinkedIn app |
| The token expires every 60 days | Generate it only after step 1, and rerun `linken-token` to renew |

## Snapshot history

| Tool | Local evidence |
| --- | --- |
| `archive_load` | Optional `snapshot: { capturedAt, complete }` uses the actual observation date, not connection dates; a skipped capture is reported; omitted metadata keeps legacy import behavior |
| `snapshot_begin` | Opens a pasted connection or follower capture (`manual-paste`) with the member's stated `capturedAt`, `complete` and `expectedRows`; a stable `importId` makes retries safe |
| `snapshot_paste` | Up to 250 lines a call, each a profile URL or `Name<TAB>URL`; one bad line refuses the whole paste |
| `snapshot_finish` | Makes a pasted capture ready once every row is in; export captures finish only through `archive_load` |
| `snapshots_list` | Completed connection or follower captures, with explicit provenance and completeness; paginated separately by kind |
| `snapshot_status` | Progress and completeness for one capture; an open capture is not a finished observation |
| `snapshot_diff` | Bounded comparison with the preceding capture; continue while `nextCursor` exists, even after an empty page |

A first capture is a baseline. Missing observations never mark anyone removed or prove an unfollow. Absences are reported only when both captures are complete.

## Safety

| Guard | Mechanism |
| --- | --- |
| Approval | Every post, comment, and file upload waits for your dialog click |
| Halt | `~/.linken/halt` stops writes and queues immediately |
| Pace | Local-date daily caps, sitting caps, and random delays |
| Credential boundary | Token stays in macOS Keychain, Linux `secret-tool`, the documented `~/.config/linken/token` chmod-600 fallback, or a deployment owner's secret store; data and `.agents/skills/` stay under the runtime owner's control |
| Proof | Nobody is removed on stale CSV rows; the live profile decides |

## Links

| Page | Link |
| --- | --- |
| Product page | <https://coloradostartups.org/linken-app/> |
| Quality | <https://colorado-startups.github.io/linken/> |
| Process | <https://colorado-Startups.github.io/linken/process.html> |
| Setup | [docs/setup.md](docs/setup.md) |
| Linux Desktop | [desktop-linux/README.md](desktop-linux/README.md) (`.flatpak`, `.deb`, `.AppImage`, FUSE fallback, recovery, and removal) |
| Multi-host MCP setup | [docs/setup-hosts.md](docs/setup-hosts.md) |
| Spec | [SPEC.md](SPEC.md) |
| Decision rules | [docs/decide.md](docs/decide.md) |
| Clean-up guide | [docs/connections.md](docs/connections.md) |
| Code | `src/` server & CLI, `.agents/skills/` & `skills/`, `rules/`, `tests/`, `quality/` |
| Legal | [Apache-2.0](LICENSE), [TRADEMARKS.md](TRADEMARKS.md) |

Open source from Colorado Startups under Apache-2.0. Not affiliated with LinkedIn.
