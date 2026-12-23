# Linken Ecosystem Alignment

> Alignment blueprint and `v1.5.0` execution ledger for [`Colorado-Startups/linken`](https://github.com/Colorado-Startups/linken) ([Issue #269](https://github.com/Colorado-Startups/linken/issues/269) closed via `#277` | [Project Board #9](https://github.com/orgs/Colorado-Startups/projects/9)).
>
> Everything below is a dated release and source-metadata receipt kept as written. None of it is evidence of npm publication, Official MCP Registry registration, or buyer proof on all hosts.

```mermaid
flowchart LR
  AI["Cloudflare Open-Weight Model & AI Apps<br/>SKILL.md + io.github.Colorado-Startups/linken"] <--> TS["Node 26 Native TypeScript + UI Build<br/>38 MCP Tools + 8 Skills + .mcpb"]
  TS <--> OSS["$0 Free Linux & macOS OSS (Apache-2.0)<br/>install.sh + Secret Service + 3-Adventure HUD"]
```

## `v1.5.2` Alignment Delivery Scoreboard (`73ba29f`)

| Milestone | PR | Status | Shipped Outcome |
| --- | --- | --- | --- |
| Free Linux OSS | `#271` | Shipped | `./install.sh` (`~/.local` + `--hardened` `/usr/local`), `linken-token` (`secret-tool` / `chmod 600`), `zenity` / `kdialog` / `/dev/tty` Publish gate |
| MCP Hosts & Registry | `#272` | Shipped | `@colorado-startups/linken`, `server.json` (`io.github.Colorado-Startups/linken`), `src/hosts.ts`, `SKILL.md`, TS `build-plugin-bundle.ts` & `build-npm.ts` |
| Adventure 2 Company Tools | `#273` | Shipped | `src/company.ts` (`5` tools -> `35` total) + `linken-company` skill (`8` total) in Terms-safe `Guided` or `API` mode |
| UI TS & Gated Routes | `#274` | Shipped | `ui/src/*.ts` compiler (`tools/build-ui.ts`), loopback CSRF + Origin + `Sec-Fetch-Site` + helper-gated HUD routes |
| Adventure 1 Personal HUD | `#275` | Shipped | Live virality meter, 90m Golden Hour timer, isolated `R/S/X/D` shortcuts, Halt Guard, Top Voice SVG gauge |
| Adventure Hub + 2 & 3 HUD | `#276` | Shipped | Responsive 3-Adventure switcher, Company Page HUD, Group Citadel + Weekly Threads, `100/100/100/100` Lighthouse |
| WebP Sprites & `v1.5.0` | `#277` | Shipped | `534 KB` (`546,980` B) across `12` `.webp` sprites (`2.26 MB` `ui/assets/` `< 3 MB` Worker cap), `tools/sample-export.ts`, closes `#269` |
| Notifications Watch & `v1.5.2` | `#278` / `#279` / `#280` / `#281` | Shipped | `notifications_{add,next,mark}` (`38` MCP tools), `+10 XP` on `done`, legacy key migration, `offset`/`nextOffset` Watch pagination, `dist/linken-v1.5.2.mcpb` |

## Language Composition (`v1.5.2` at `73ba29f`)

| Language | Share (`v1.5.0`) | Role in `Colorado-Startups/linken` |
| --- | --- | --- |
| **TypeScript** | `81.3%` (`963.6 KB`, `101` `.ts` files) | All MCP server code (`src/`), HUD source (`ui/src/`), build/bundle tools (`tools/*.ts`), and tests (`tests/`) on Node `>= 26` |
| **JavaScript** | `13.1%` (`155.3 KB`) | Zero-import trusted helper (`trusted/linken-linkedin.mjs`), compiled browser HUD (`ui/*.js`), and `quality/collectors/` |
| **HTML + CSS** | `3.3%` (`38.1 KB`) | Local 3-Adventure HUD shell (`ui/index.html`, `ui/game.css`) and quality reports |
| **Python + Shell** | `2.3%` (`27.6 KB`) | Merge policy gate (`tools/merge_policy*.py`), POSIX `install.sh`, `trusted/linken-token`, `trusted/linken-linkedin`, `plugin/*.sh` |

## Distribution, OSS & Privacy Guardrails

| Pillar | Standard |
| --- | --- |
| License & Distribution | Public `Apache-2.0`; `$0` free self-install for Linux and macOS community builders (`./install.sh` per the [canonical README](https://github.com/Colorado-Startups/linken/blob/main/README.md); the scoped `npx` form applies only after the exact published npm version is verified) |
| Public Repo Boundary | Zero commercial store pricing or purchase flows in `Colorado-Startups/linken`; downstream commercial packaging lives separately |
| AI App Support & Privacy | Start with your own open-weight model on Cloudflare paired with Linken docs, or connect AI apps you already use like Hermes, OpenCode, and Devin; only you see your data (`EXCLUDED_AI_PLATFORMS` enforces the supported-app allow-list) |
