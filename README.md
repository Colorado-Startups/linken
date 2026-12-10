# Linken

<p align="center"><img src="ui/assets/art/hero-linken.png" alt="Linken, a traveler in a cobalt jacket carrying a glowing lantern and field notebook" width="320"></p>

Host-agnostic LinkedIn MCP server and local workspace tools for Antigravity, OpenCode, Zed, Goose, Ollama/MCP clients, and Claude. Nothing publishes until you click Publish in your own approval dialog.

| Post | Replies | Inbox | Clean up | Grow |
| --- | --- | --- | --- | --- |
| Score human wit, dryness, and mission fit before your click | 3-step Boss Battle rebuttal check (intent, fact risk, witty move) | Triage threads by mission value vs spam from your export | Keep allies, check live profiles, track 30k capacity headroom | Rank dormant export allies and follow-ups with zero scraping |

```mermaid
flowchart LR
  H[AI host: Antigravity / OpenCode / Zed / Goose / Ollama / Claude] -->|stdio MCP| S[Linken CLI & server]
  S -->|LINKEN_GATES| G[Host-neutral gates]
  G -->|LINKEN_HELPER_CMD| K[Trusted helper + Keychain token]
  K -->|Publish dialog = yes| L[LinkedIn API]
```

## Try it in 2 minutes

| Step | Command |
| --- | --- |
| 1 | `npm run sample` |
| 2 | Start via `npx linken` or add to your MCP host ([setup-hosts.md](docs/setup-hosts.md)) |
| 3 | Call `archive_load` on `~/.linken-sample`, then `connections_summary` and `people_suggest` |

## Install

macOS with Node 26 or newer (`./install.sh` supports Homebrew, nvm, and Volta by default without `sudo`; add `sudo ./install.sh --hardened` for root-owned `/usr/local`).

| Step | Do |
| --- | --- |
| 1 | `git clone https://github.com/Colorado-Startups/linken && cd linken && npm ci && ./install.sh` |
| 2 | Create a LinkedIn app on a Page you administer, add its 2 products, generate a token, then run `linken-token`: [docs/setup.md](docs/setup.md) |
| 3 | Connect `npx linken` (or `/abs/path/src/cli.ts`) in your MCP host and ask it to call `linken_status` |

| Learned the hard way | Do |
| --- | --- |
| Several Pages share a name | Pick the Page by its URL before saving your LinkedIn app |
| The token expires every 60 days | Generate it only after step 1, and rerun `linken-token` to renew |

## Safety

| Guard | Mechanism |
| --- | --- |
| Approval | Every post, comment, and file upload waits for your dialog click |
| Halt | `~/.linken/halt` stops writes and queues immediately |
| Pace | Local-date daily caps, sitting caps, and random delays |
| Local | Token stays in macOS Keychain; data and `.agents/skills/` stay local |
| Proof | Nobody is removed on stale CSV rows; the live profile decides |

## Links

| Page | Link |
| --- | --- |
| Quality | <https://colorado-startups.github.io/linken/> |
| Process | <https://colorado-Startups.github.io/linken/process.html> |
| Setup | [docs/setup.md](docs/setup.md) |
| Multi-host MCP setup | [docs/setup-hosts.md](docs/setup-hosts.md) |
| Spec | [SPEC.md](SPEC.md) |
| Decision rules | [docs/decide.md](docs/decide.md) |
| Clean-up guide | [docs/connections.md](docs/connections.md) |
| Code | `src/` server & CLI, `.agents/skills/` & `skills/`, `rules/`, `tests/`, `quality/` |
| Legal | [Apache-2.0](LICENSE), [TRADEMARKS.md](TRADEMARKS.md) |

Open source from Colorado Startups under Apache-2.0. Not affiliated with LinkedIn.
