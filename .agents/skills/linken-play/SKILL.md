---
name: linken-play
description: Guide members through Lightbringer's Codex RPG progression, 60-second LinkedIn playbooks, Top Voice beacon scoring, and documented 13-host MCP setup. Use when asked to play the LinkedIn game, read a Codex guide, check quests or Golden Hour, or pair Linken with an AI host.
---

# Lightbringer's Codex: Play LinkedIn as an RPG

Every real action on LinkedIn lights one of the seven realm regions, earns XP across Influence, Renown, Fellowship, and Wit, and fuels a healthy 2 to 4 beacons per ISO week without spam or automation.

```mermaid
flowchart LR
  S["Check quests & hearts"] --> G["Read a 60s Codex guide"]
  G --> F["Score draft in Founder's Forge"]
  F --> P["Publish with human approval (opens 90m Golden Hour)"]
  P --> R["Reply in Troll's Ravine (+Renown, +1 Heart)"]
  R --> L["Log outcome at Top Voice Lighthouse"]
```

## Game Loop & Seven Regions

| Region | Stat | Core Action |
| --- | --- | --- |
| `founders_forge` | Influence | Score drafts (`post_analyze`) until `verdict` is `ready` |
| `public_square` | Influence | Light a beacon (`post_publish` after human Publish click) |
| `trolls_ravine` | Wit | Decode comments (`comment_analyze`) and reply during Golden Hour |
| `bridge_of_allies` | Fellowship | Rekindle warm connections (`people_suggest` and `people_mark`) |
| `whispering_inbox` | Fellowship | Clear waiting messages (`inbox_next` and `inbox_mark`) |
| `guild_citadel` | Renown | Steward connection and group caps safely (`connections_*`, `groups_*`) |
| `top_voice_lighthouse` | Renown | Complete Codex guides, audit profile, and log real-world outcomes |

## Six 60-Second Codex Guides (`src/guides.ts`)

| Guide ID | Region | Focus |
| --- | --- | --- |
| `lightbringers_code` | `top_voice_lighthouse` | Verified proof, 2 to 4 beacons/week Weekly Cadence Flame, real outcomes |
| `hooks_and_saves` | `founders_forge` | Strong line-1 hooks, save-worthy artifacts, 90-minute Golden Hour |
| `slaying_trolls` | `trolls_ravine` | 3-step `comment_analyze`, spotting bait traps, calm wit for onlookers |
| `warm_allies` | `bridge_of_allies` | Own-export ally discovery via `Connections.csv`, zero cold scraping |
| `safe_pace_terms` | `guild_citadel` | Daily pace caps (25/50/80), Keychain isolation, warning halt file |
| `pairing_ai_companion` | `whispering_inbox` | Choosing one of the 13+ documented MCP host routes (`src/hosts.ts`) |

## Core Rules

| Rule | Why |
| --- | --- |
| Rest days never break the Weekly Cadence Flame | Healthy pace is 2 to 4 beacons per ISO week, never daily burnout |
| Hearts recover on Golden Hour replies (max 5) | Rewards fast, thoughtful conversation right after publishing |
| Warnings and bait traps cost 1 heart and halt automation | Protects account standing before any pace violation occurs |
| All 13+ hosts require explicit human Publish approval | Claude, OpenAI, xAI, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama/Open WebUI, LM Studio/AnythingLLM |

## Full Playbook Reference

Every playbook below is bundled directly in this skill so MCP-only hosts can read steps and checklists without filesystem access.

### 1. The Lightbringer's Code (`lightbringers_code` · `top_voice_lighthouse`)

Ship verified proof, hold a steady 2 to 4 beacons a week, and build real trust instead of vanity noise.

**Steps**
1. Lead with lived work: share shipped artifacts, measured results, or concrete tradeoffs from your own projects.
2. Score every draft with post_analyze until the verdict is ready and generic AI filler is gone.
3. Keep the Weekly Cadence Flame lit at 2 to 4 beacons per ISO week; rest days never break your streak.
4. Log real-world outcomes (replies, referrals, booked talks) at Top Voice Lighthouse so quality stays visible.

**Checklist**
- Every number in the draft is verified or labeled as a goal
- Zero hollow engagement bait or invented claims
- Human reads exact text and clicks Publish in the approval dialog

### 2. Hooks, Saves, and the Golden Hour (`hooks_and_saves` · `founders_forge`)

Earn bookmarks in the first two lines, then stay present during the 90-minute Golden Hour after publishing.

**Steps**
1. Open line 1 with one concrete contrast, benchmark, or lesson before the fold.
2. Include compact reference tables, checklists, or 5-slide carousels that readers save for later.
3. After post_publish opens the 90-minute Golden Hour, answer early comments in the ravine for bonus Renown and heart recovery.

**Checklist**
- First two lines state clearly who benefits and what changed
- Post delivers one reusable artifact or framework worth saving
- 15 minutes reserved after publishing to reply to early readers

### 3. Slaying Trolls in the Ravine (`slaying_trolls` · `trolls_ravine`)

Decode subtext, verify facts, and disarm bad-faith bait without feeding spirals or losing a heart.

**Steps**
1. Run comment_analyze with postContext and knownFacts to decode intent, check facts, and select a calm rebuttal angle.
2. Spot troll bait traps: hostile absolutes, personal jabs, or off-topic provocations meant to derail your thread.
3. Write crisp, fact-grounded wit for silent readers watching the thread, or skip and hide noise instead of arguing.

**Checklist**
- Intent decoded before drafting a reply
- Every factual claim checked against known sources
- Exact reply approved by the member before comment_create

### 4. Warm Allies Over Cold Pitching (`warm_allies` · `bridge_of_allies`)

Reconnect with peers who already know your work from your own LinkedIn export, with zero scraping.

**Steps**
1. Load your local LinkedIn data archive with archive_load (Connections.csv and messages.csv).
2. Call people_suggest to rank mission-aligned allies by shared context and conversation depth.
3. Send a specific human catch-up note yourself, then mark ally, contacted, or skipped via people_mark.

**Checklist**
- Data comes strictly from your own local export
- Catch-up message cites real shared work or history
- Zero automated mass invites or cold pitch templates

### 5. Safe Pace, Caps, and Platform Terms (`safe_pace_terms` · `guild_citadel`)

Respect daily pace caps, isolate Keychain credentials, and halt immediately on any platform warning.

**Steps**
1. Warm up gradually: 25 actions/day on days 1 to 3, 50/day on days 4 to 7, and 80/day from day 8 with 15 to 45s random gaps.
2. Read only the single visible card or page you opened; never crawl profiles or automate background clicks.
3. On any CAPTCHA, checkpoint, or rate warning, log a warning immediately so the shared halt file stops all writes.

**Checklist**
- LINKEDIN_ACCESS_TOKEN stays in Keychain or host app, never in server env
- Every publish and comment passes explicit human approval
- Daily and sitting caps verified before any cleanup or group review

### 6. Pairing Your AI Companion (`pairing_ai_companion` · `whispering_inbox`)

Connect Claude, OpenAI Codex, xAI Grok, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama, or LM Studio over standard MCP.

**Steps**
1. Choose your host from AI_HOSTS and use its documented CLI, JSON, YAML, or deeplink recipe from buildHostRecipes. Recipe and schema checks are not buyer-host proof.
2. Run linken_status to confirm connection health and load your voice guide (voice.md) and mission context (mission.json).
3. Rehearse one full flow with LINKEN_DRY_RUN=1 before your first live post so every gate is familiar.

**Checklist**
- Use the source, installed, or verified published-version command in docs/setup-hosts.md, or the MCP URL for a deployment you control
- Voice guide and mission file reviewed in LINKEN_HOME
- Dry-run rehearsal completed with zero live network writes
