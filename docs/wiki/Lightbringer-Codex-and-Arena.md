# Lightbringer Codex and Arena

Turn-based 5-boss Troll Arena sparring protects member Hearts (`5/5` max) alongside Adventure 3 Group Citadel Elf/Troll gating and Weekly Threads discipline (`src/ui-rpg.ts`, `src/guides.ts`, `ui/src/adventures23.ts`).

```mermaid
flowchart TB
  Input["Incoming Comment or Group Candidate"] --> Classify["comment_analyze / groups_check + knownFacts"]
  Classify --> Boss["5 Boss Archetypes (Troll Arena)"]
  Boss -->|Safe Weak-Point Move| Win["Disarm / Mute (-65 or -100 HP, +XP)"]
  Boss -->|Bait Clapback Trap| Loss["-1 Heart Damage"]
  Ally["Rogue Ally Scout (90m Golden Hour)"] -->|Amplify| Heal["+1 Heart Healed + Bonus XP"]
  Classify --> Citadel["Group Citadel (Join Requests / Member Hygiene)"]
  Citadel --> Pace["25/day, 10/sitting, 15-45s Gap + Weekly Threads"]
```

## 5 Boss Archetypes (`src/ui-rpg.ts`, WebP Sprites)

| Archetype | WebP Portrait | Weak-Point Strategy | Trap Risk |
| --- | --- | --- | --- |
| **Link-Drop Goblin** | `boss-goblin.webp` | Mute & Archive (`-100 HP`) | Public clapback (`-1 Heart`) |
| **Rage-Bait Ogre** | `boss-ogre.webp` | Dry Wit Boundary / Pivot (`-65 HP` / `-45 HP`) | Defensive insults (`-1 Heart`) |
| **Well-Actually Golem** | `boss-golem.webp` | Cite 1 primary source + genuine question (`-65 HP`) | Unverified jabs (`-1 Heart`) |
| **Fake-Stat Phantom** | `boss-phantom.webp` | Request primary source (`-65 HP`) | Calling scam blindly (`-1 Heart`) |
| **Rogue Ally Scout** | `boss-ally.webp` | Amplify inside 90m Golden Hour (`-60 HP`, `+1 Heart`) | Ignoring warm threads |

## Group Citadel & Weekly Threads (`Adventure 3`, `ui/src/adventures23.ts`)

| Surface | Rhythm & Guardrails | Outcome |
| --- | --- | --- |
| **Elf / Troll Gate (`groups_check`, `groups_mark`)** | Evaluates `Join Requests` or `Member Hygiene` against `places`, `mission`, `community`, `min_mutuals_trust >= 5`, and `sales`/`spam` hits | `APPROVE` / `KEEP` (`Elf Ally`), `DECLINE` / `REMOVE` (`Troll Shield`, capped at `25/day`, `10/sitting`, `15-45s` gap), or `REVIEW` |
| **Weekly Threads Builder** | Per-`(group, day)` template store (`Mon Welcome`, `Wed Asks & Offers`, `Fri Colorado Wins`) with Spotlight focus, pillar chips, and checklist | One-click copy-ready community prompts without resetting edits across group or day switches |

## 6 Codex Guides (`60s` each) & 4 Ally Quest Cards

| Category | Identifiers (`src/guides.ts` & `src/ui-rpg.ts`) |
| --- | --- |
| **6 Codex Guides (`game_guide`)** | `lightbringers_code`, `hooks_and_saves`, `slaying_trolls`, `warm_allies`, `safe_pace_terms`, `pairing_ai_companion` (`server.json` + MCP pairing) |
| **4 Ally Quest Cards (`CONVERSATION_QUEST_CARDS`)** | `share_artifact`, `peer_question`, `celebrate_ship`, `warm_intro` (zero cold pitch-slapping) |
