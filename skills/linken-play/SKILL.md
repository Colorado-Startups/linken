---
name: linken-play
description: Guide members through Lightbringer's Codex RPG progression, 60-second LinkedIn playbooks, Top Voice beacon scoring, and verified 8-host MCP pairing. Use when asked to play the LinkedIn game, read a Codex guide, check quests or Golden Hour, or pair Linken with an AI host.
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
| `pairing_ai_companion` | `whispering_inbox` | Connecting any of the 8 verified MCP hosts (`src/hosts.ts`) |

## Core Rules

| Rule | Why |
| --- | --- |
| Rest days never break the Weekly Cadence Flame | Healthy pace is 2 to 4 beacons per ISO week, never daily burnout |
| Hearts recover on Golden Hour replies (max 5) | Rewards fast, thoughtful conversation right after publishing |
| Warnings and bait traps cost 1 heart and halt automation | Protects account standing before any pace violation occurs |
| All 8 hosts require explicit human Publish approval | Devin, Claude, Antigravity, Zed, OpenCode, Goose, Ollama, Microsoft 365 Copilot |
