# Linken Wiki (released `v1.6.1`, `v1.5.2` preserved)

Linken is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so check its work before anything posts ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)). Local-first LinkedIn MCP server and sunlit 3-Adventure 3D HUD framed as **The Lightbringer's Realm** (`$0` Apache-2.0 Linux & macOS OSS behind an explicit human Publish gate).

This folder (`docs/wiki/`) in `Colorado-Startups/linken` is the canonical wiki source. `.github/workflows/wiki.yml` publishes changes on `main` automatically to the repository wiki tab.

| Proof boundary | Meaning |
| --- | --- |
| Public product page | [coloradostartups.org/linken-app/](https://coloradostartups.org/linken-app/) (linked from `README.md` via `#308`, `589262f`) |
| Released `v1.6.1` (`3f419e6`) | `44` tools, `8` skills, Schema v4, `6` snapshot-history tools. Immutable release with `12` assets (Linux Flatpak, `.deb`, `.AppImage`, `linken-v1.6.1.mcpb`, checksums, manifest, metainfo); `16/16` clean Ubuntu 26.04.1 LTS walkthrough checks passed (`#336`, `#337` closed; `#339` open for decorative video loops) |
| Released `v1.6.0` (`2c352f6`) | Immutable release preserved unchanged (superseded by `v1.6.1` for `#336` and `#337`) |
| Released `v1.5.2` (`73ba29f`) | `38` tools, `8` skills, Schema v3 (`linken-v1.5.2.mcpb` only; preserved unchanged). Dated receipts below (Lighthouse, timings, sizes) describe this tag as written |
| Host coverage | Run your own open-weight model on Cloudflare paired with Linken's docs, or connect AI apps you already use like Hermes, OpenCode, and Devin over MCP. Only you see your data. Documented recipes are schema/handshake proof, not end-to-end buyer testing on every host/OS combination |
| Package identity | `@colorado-startups/linken` metadata exists in source. npm publication and Official MCP Registry registration are **not** claimed until the frozen artifact is verified |

```mermaid
flowchart LR
  Hosts["Cloudflare Open-Weight Model & AI Apps (stdio / .mcpb / HTTP OAuth)"] -->|MCP + skills/list| Server["Linken v1.5.2 (src/server.ts + src/company.ts + src/notifications.ts)"]
  Server -->|SQLite WAL| DB["Schema v3 released / v4 unreleased source (src/state.ts + src/game.ts)"]
  Server -->|Loopback 127.0.0.1:4173| HUD["3-Adventure 3D HUD (100/100/100/100 Lighthouse)"]
  Server -->|LINKEN_GATES + Pace Caps| Helper["Trusted Helper (trusted/linken-linkedin.mjs)"]
  Store["macOS Keychain / Linux Secret Service or 600 Token"] -->|stdin pipe| Helper
  Helper -->|osascript / zenity / kdialog / dev-tty| Gate{"Human Publish Gate"}
  Gate -->|explicit Publish| API["LinkedIn REST API"]
```

## `v1.5.2` Architecture & KPI Snapshot

Dated receipts for the released `v1.5.2` tag (`73ba29f`) as written. They are historical release evidence, not current buyer or deployed proof.

| Dimension | `v1.5.2` Receipt (`73ba29f`) | Details |
| --- | --- | --- |
| **MCP Tools & Skills** | `38` tools & `8` workflow skills | `30` core/game/analytics + `5` Company Page (`linken-company`) + `3` Notifications Watch tools |
| **AI Apps & Registry Metadata** | Open-weight Cloudflare model + MCP apps | `@colorado-startups/linken`, `io.github.Colorado-Startups/linken`, `dist/linken-v1.5.2.mcpb`; metadata is not npm publication or Registry registration |
| **Free Linux & macOS OSS** | `$0` Apache-2.0 (`./install.sh`) | Secret Service (`secret-tool`) / `chmod 600` XDG + `zenity` / `kdialog` / `/dev/tty` gate |
| **3-Adventure 3D HUD** | Personal, Company, Group & Watch | `100/100/100/100` Lighthouse (`PR #276`, `#278`), `534 KB` (`546,980` B) across `12` WebP sprites |
| **Runtime & CPU Budget** | Node `>= 26` native `.ts` (`< 5 ms`) | Zero-build `src/*.ts`, `< 1.5 ms` SQLite WAL transactions, `< 3 MB` Worker asset ceiling |

## Navigation

| Page | Covers |
| --- | --- |
| [Realm Regions and HUD](https://github.com/Colorado-Startups/linken/wiki/Realm-Regions-and-HUD) | 3-Adventure Hub (Personal Profile, Company Page `API`+`Guided`, Group Citadel + Weekly Threads), `100/100/100/100` Lighthouse, `534 KB` WebP sprites |
| [Top Voice and Outcome Radar](https://github.com/Colorado-Startups/linken/wiki/Top-Voice-and-Outcome-Radar) | 6 editorial pillars (`< 1 ms`), `analytics_sync` Outcome Ledger, `company_analytics_sync` KPIs |
| [AI App MCP Pairing](https://github.com/Colorado-Startups/linken/wiki/AI-App-MCP-Pairing) | Running your own open-weight model on Cloudflare or connecting AI apps you already use, `server.json`, `SKILL.md`, `linken-v1.6.1.mcpb` |
| [Lightbringer Codex and Arena](https://github.com/Colorado-Startups/linken/wiki/Lightbringer-Codex-and-Arena) | 5-boss Troll Combat matrix (`.webp`), 6 60-second Codex guides, Group Elf/Troll & Weekly Threads rhythm |
| [Safety Gates and Schema](https://github.com/Colorado-Startups/linken/wiki/Safety-Gates-and-Schema) | macOS + Linux (`zenity`/`kdialog`/`/dev/tty`) Human Publish Gate, Keychain & Secret Service isolation, Schema v3 |
| [Ecosystem Alignment](https://github.com/Colorado-Startups/linken/wiki/Ecosystem-Alignment) | `v1.5.2` shipped alignment (`#269` via `#277`; Notifications Watch `#278`/`#280`/`#281`), TypeScript `81%+` footprint, Apache-2.0 OSS |

## 38 MCP Tools Across 8 Workflow Skills (released `v1.5.2`)

Tool counts below describe the released `v1.5.2` artifact. Released `v1.6.1` (`3f419e6`) carries `44` tools including `6` snapshot-history tools; measure the chosen artifact, never assume one count covers both.

| Skill | Tools (`38` total) | Role |
| --- | --- | --- |
| `linken-post` (`4`) | `linken_status`, `post_analyze`, `post_publish`, `comment_create` | Draft scoring, media upload, gated personal posts & comments |
| `linken-inbox` (`4`) | `archive_load`, `inbox_next`, `reply_open`, `inbox_mark` | Local `.zip` export ingestion & inbox thread triage |
| `linken-replies` (`8`) | `replies_sync`, `replies_add`, `replies_next`, `replies_mark`, `comment_analyze`, `notifications_add`, `notifications_next`, `notifications_mark` | Comment queue sync, Golden Hour replies & Notifications Watch (`+10 XP` done) |
| `linken-cleanup` (`6`) | `connections_list`, `connections_mark`, `connections_next`, `connections_check`, `connections_summary`, `connections_check_list` | Live-profile-verified connection pruning & cap checks |
| `linken-grow` (`2`) | `people_suggest`, `people_mark` | Warm mission-aligned allies from local `Connections.csv` & `messages.csv` |
| `linken-groups` (`3`) | `groups_list`, `groups_check`, `groups_mark` | Local-card Elf/Troll join request & member hygiene within pace caps |
| `linken-company` (`5`) | `company_list`, `company_draft_analyze`, `company_post_publish`, `company_comments_next`, `company_analytics_sync` | Company Page management in Terms-safe `Guided` or gated `API` mode |
| `linken-play` (`6`) | `game_state`, `game_quests`, `game_topvoice`, `game_guide`, `game_act`, `analytics_sync` | Lightbringer RPG state, quests, Codex guides, Top Voice radar & creator sync |

## Release Scoreboard

| Version | Commit | Focus |
| --- | --- | --- |
| `v1.6.1` | `3f419e6` | Bundled AppImage GStreamer plugins (`#336`), atomic `linken-v1.6.1.mcpb` release (`#337`), `12` immutable assets, `16/16` Ubuntu 26.04.1 LTS walkthrough pass (`flatpak,deb,appimage` + `.mcpb`) |
| `v1.6.0` | `2c352f6` | First GNOME 51 Linux desktop release (`44` tools, `6` snapshot-history tools, `17` host recipes; immutable tag preserved unchanged) |
| `v1.5.1` | `692e833` | Notifications Watch (`notifications_{add,next,mark}`, `+10 XP` on `done`, HUD `Watch` queue, `38` tools, `#278`, `#279`) |
| `v1.5.2` | `73ba29f` | Notifications Watch `v1.5.1` key migration, distinct `commentUrn` actors, `offset`/`nextOffset` pagination (`#280`, `#281`, `367/367` tests) |
| `v1.5.0` | `463b786` | `534 KB` WebP sprites (`#277`), 3-Adventure 3D HUD (`100/100/100/100` Lighthouse, `#276`), Adventure 1 HUD (`#275`), UI TS + gated routes (`#274`), `linken-company` 35 tools / 8 skills (`#273`), MCP host recipes & `server.json` (`#272`), Free Linux OSS (`#271`) |
| `v1.4.4` | `2bf1f49` | Lifetime `IMPRESSION` + `COMMENT` + `REACTION` dedup guard & URN validation (`#259`) |
| `v1.4.3` | `434b1e3` | Universal `.mcpb` / Agent Plugins `1.0.0` packager (`#256`), `/rest/me` `403` fallback + `analytics_sync` (`#257`) |
| `v1.4.2` | `2047e1c` | `Config.mediaStat` Worker seam (`#255`) |
| `v1.4.1` | `d97ffeb` | Restored Linken hero, tactile 3D diorama bosses/islands, minimal-text HUD |
| `v1.4.0` | `f81f534` | Schema v3 RPG engine, Top Voice Radar, Codex, 5 game MCP tools, L6 HUD |

## Canonical Work Navigation

Current status, priorities, and sequencing live only on [Project Board #9](https://github.com/orgs/Colorado-Startups/projects/9) and the issue tracker; this wiki does not duplicate them.

| Canonical item | Scope |
| --- | --- |
| Snapshot history | [S1 `339185607`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=339185607) read-only diagnosis and ownership-safe resume; [S2 `344737365`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737365) guarded manual abandon (primitives in `v1.6.1` `3f419e6`, PR `#292` and PR `#314`, verified on clean tarball + local `workerd 2026-12-17` with `16/16` S2 refusals and `300`-row DO-eviction abandon; contracts open pending buyer/device UI proof) |
| Release proof | [R1 `339185571`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=339185571) Done (`#333`, `f26af54`); [R2 `344737375`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737375) Done (`v1.6.1`, `3f419e6`, `linux-release` `51853444114`, `linux-walkthrough` `51854673746` `16/16` pass across `flatpak,deb,appimage` + `.mcpb`; `#336`/`#337` closed; `#339` open for decorative video loops); [R3 `344737387`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737387) npm then Registry resolution |
| Portability | [P1 `343786379`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=343786379) official third-party eligibility and consent; [P2 `344737368`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737368) authorized baseline; [P3 `344737370`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737370) changelog within consent |
| [Issue `#293`](https://github.com/Colorado-Startups/linken/issues/293) | Archive input ambiguity and schema validation (merged in unreleased source via PR `#312`) |
| [Card `344688073`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344688073) | W1 public tracking-rules cleanup |

## Canonical Character Art & Naming (Brand Decisions 141 & 147)

Per Brand ([`Colorado-Startups/brand@v6.1.0`](https://github.com/Colorado-Startups/brand/releases/tag/v6.1.0), Decisions 147 and 151 to 154; [`61797e5`](https://github.com/Colorado-Startups/brand/commit/61797e565d68f7ef5d9a32f456411a9963139d07), Decisions 155 and 156; docs head [`f52e518`](https://github.com/Colorado-Startups/brand/commit/f52e51812b95cf82a4bac42d84e92ac3d1a900e5)): **Linken is an open-source Hero Agent from Colorado Startups. It runs in your own AI tool and can make mistakes, so check its work before anything posts.**

| Asset | Canonical Source |
| --- | --- |
| Portrait (`512x512` Web) | ![Linken](https://coloradostartups.org/art/avatars/linken.png) ([`coloradostartups.org/art/avatars/linken.png`](https://coloradostartups.org/art/avatars/linken.png)) |
| Master (`1024x1024` PNG) | [`character-kit/avatars/linken-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/linken-1024.png) |
| Wide Brand Card (`1280x640`) | [`brand/dist/social/link.jpg`](https://github.com/Colorado-Startups/brand/blob/main/dist/social/link.jpg) |

**Sync rule:** `Colorado-Startups/brand` owns wide cards, keeper stills, and Rive scenes; `Colorado-Startups/character-kit` owns `512`/`1024` gold-octagon avatars and SHA-256 `avatars/manifest.json`. Upgraded `ui/assets/art/hero-linken.png` and `.webp` to the hand-painted cobalt-tunic elf scout style (`linken#306`).
