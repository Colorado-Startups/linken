# Realm Regions and HUD

Local sunlit **3-Adventure 3D HUD** (`node src/cli.ts ui` from a source checkout, or `linken ui` from an installed package, at `http://127.0.0.1:4173`) with `534 KB` WebP diorama sprites and a strict `< 5 ms` CPU budget. The `100/100/100/100` Lighthouse score (`PR #276`) and timings below are dated `v1.5.2` receipts as written, not new deployed proof. The scoped `npx` command form applies only after the exact published npm version is verified.

```mermaid
flowchart TB
  Hub["Adventure Hub (tablist: Arrow / Home / End)"] --> Adv1["Adventure 1: Personal Profile"]
  Hub --> Adv2["Adventure 2: Company Page Citadel"]
  Hub --> Adv3["Adventure 3: Group Citadel"]

  Adv1 --> R1["1. Founder's Forge (Drafts & Hookshot)"]
  Adv1 --> R2["2. Public Square (Human Publish Gate)"]
  Adv1 --> R3["3. Bridge of Allies (Warm Network & Halt Guard)"]
  Adv1 --> R4["4. Troll's Ravine (5-Boss Arena & Golden Hour)"]
  Adv1 --> R5["5. Whispering Inbox (R/S/X/D Shortcuts)"]
  Adv1 --> R6["6. Guild Citadel (30k Cap & Pace)"]
  Adv1 --> R7["7. Top Voice Lighthouse (Radar, Audit & Ledger)"]

  Adv2 --> C1["Page Selector (API-ready vs Guided)"]
  Adv2 --> C2["Company Draft Studio + Human Gate"]
  Adv2 --> C3["Company Comments Queue + KPI Engagement Ring"]

  Adv3 --> G1["Join Requests / Member Hygiene + 25/25 Pace"]
  Adv3 --> G2["Elf / Troll Gate Card Scorer"]
  Adv3 --> G3["Weekly Threads Builder (Mon / Wed / Fri)"]
```

## 3-Adventure HUD Architecture (`ui/src/` & `src/ui.ts`)

| Adventure | Sub-Views & Controls | Local API Routes (`127.0.0.1` Loopback) |
| --- | --- | --- |
| **Adventure 1: Personal Profile** | `9` sub-tabs (`All`, `Overworld`, `Forge`, `Arena`, `Watch`, `Allies`, `Dungeon`, `Codex`, `AI Apps`), 7-island tilt canvas, virality fold meter, 90m Golden Hour bar, Notifications Watch (`+10 XP` done), isolated `R/S/X/D` Inbox triage, Top Voice SVG gauge | `GET /api/state`, `/api/notifications`, `/api/game/*`, `/api/replies`, `/api/inbox`, `/api/connections`; `POST /api/analyze-post`, `/api/hookshot`, `/api/publish`, `/api/analyze-comment`, `/api/notifications/{add,mark}`, `/api/replies/mark`, `/api/inbox/mark`, `/api/connections/rate`, `/api/game/act`, `/api/analytics/sync` |
| **Adventure 2: Company Page** | Page selector (`company.json`), `API-ready` vs `Guided` mode badge, 3,000-char / `15-140` hook / `0-1` link / `0-3` tag meter, Human Publish Gate checkbox (`202` / dry-run / Guided checklist / API publish), comments queue, KPI + SVG Engagement Ring | `GET /api/company`, `/api/analytics`; `POST /api/company/analyze`, `/api/company/publish`, `/api/company/comments`, `/api/analytics/sync` |
| **Adventure 3: Group Citadel** | Group selector, `Join Requests` vs `Member Hygiene`, Halt Guard lock, `Today: 0/25` & `Sitting: 0/25` pace badges (day 1-3; sitting rises to `40` from day 8 per `src/connections.ts`, `15-45s` gap, `>= 5` mutual trust), Elf/Troll card scorer, per-`(group, day)` Weekly Threads Builder (`Mon Welcome`, `Wed Asks & Offers`, `Fri Colorado Wins`) | `GET /api/groups`; `POST /api/groups/check`, `/api/groups/mark` |

## HUD Quality, WebP Assets & Security Contract

| Layer | Verified Benchmark (`v1.5.2`) | Implementation |
| --- | --- | --- |
| **Lighthouse Audit** | `100/100/100/100` (Perf, A11y, Best Practices, SEO) at `82ccb80` (`#276`) & `#278` | `:focus-visible` outlines, ARIA `tablist` / `progressbar` (`aria-valuenow`), WCAG AA `#8c5604` contrast, `<= 900px` & `<= 480px` grids |
| **WebP Sprites & Asset Cap** | `534 KB` (`546,980` B) across `12` `.webp` sprites (`2.26 MB` total `ui/assets/` `< 3 MB` Worker cap) | `8` art sprites (`ui/assets/art/*.webp`) + `4` 3D relics (`ui/assets/meshy/*.webp`) + `256x256` painterly `hero-linken.png` (Decision 141) + `3` `.mp4` loops |
| **TypeScript UI Build** | `0` drift (`node tools/build-ui.ts --check`) | `ui/src/{api,audio,dom,map,adventure1,adventures23,game}.ts` compiled to `ui/*.js` |
| **DOM & Canvas Safety** | `0` `innerHTML`, `0` `eval` (`ast-grep` & `semgrep` clean) | `ui/dom.js` (`createElement` + `textContent` + SVG NS) & `ui/map.js` interactive drag-tilt canvas |
| **Loopback & CSRF Defense** | Strict `UI_CSP` (`default-src 'self'`) | Validates `127.0.0.1`/`localhost` `Host` & `Origin`, `Sec-Fetch-Site: same-origin`, `timingSafeEqual` `x-linken-csrf` |
| **Audio Synth** | `0` external audio files | `ui/audio.js` muteable Web Audio synth FX (`chime`, `chest`, `hit`, `warn`) |
