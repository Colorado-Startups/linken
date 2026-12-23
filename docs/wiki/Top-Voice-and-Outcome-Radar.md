# Top Voice and Outcome Radar

Tracks 6 project-defined coaching pillars in `< 1 ms` CPU over indexed local SQLite state (`src/topvoice.ts`), paired with `analytics_sync` (`v1.4.4`) and Adventure 2 Company Page analytics (`company_analytics_sync` in `v1.5.0`). These pillars are Linken's own local coaching model: they are not a LinkedIn official scoring formula, and no pillar or tier guarantees any badge, editorial evaluation, or growth outcome.

```mermaid
flowchart LR
  Drafts["Post Scores & voice.md"] --> Radar["6-Pillar Top Voice Radar (< 1 ms)"]
  Arena["Thread Depth & 90m Golden Hour"] --> Radar
  Sync["analytics_sync (share / ugcPost dedup)"] --> Ledger["Outcome Ledger (post-log)"]
  Ledger --> Radar
  Profile["auditProfileCoherence (mission.json)"] --> Radar
  Radar --> Action["Tier (Spark / Rising / Contender / Top Voice Pace) + Top Move"]
  Company["company_analytics_sync (API or Guided Snapshot)"] --> Ring["Adventure 2 KPIs & Engagement Ring"]
```

## 6 Editorial Pillars (`computeTopVoiceRadar`)

| Pillar | Source Signals | Target / Scoring Basis |
| --- | --- | --- |
| **Original Voice** (`original_voice`) | `voice.md` loaded (`+40`), `game_beacons` average score (`+30`), `post_analyze_ready` count (`+30`) | `Ready >= 75` with clear founder voice and concrete proof |
| **Niche Authority** (`niche_authority`) | `mission.json` terms (`+40`), lit realm regions (`+30`), Outcome Ledger posts & rare drops (`+30`) | Rare drop at `impressions >= 500`, `comments >= 3`, or `reactions >= 15` |
| **Sustainable Cadence** (`sustainable_cadence`) | 12-week trailing shares (`24` target = `2+/wk`) + ISO week streak (`+30`) | `2` to `4` beacons/week; rest days never break streak |
| **Conversation Depth** (`conversation_depth`) | 30-day `comment_create`, `reply_done`, `troll_spar_win`, and 90m Golden Hour answers | Early comment replies inside 90m Golden Hour (`+1 Heart`) |
| **Trust & Composure** (`trust_and_composure`) | Hearts (`5/5`) minus `pace_warning` (`-10`), `troll_bait_trap` (`-5`), active `halt` file (`-30`) | Calm, fact-grounded wit (`0` Heart traps) |
| **Profile Coherence** (`profile_coherence`) | Weekly `profile_audit` freshness (`+50` within 7d) + `auditProfileCoherence` match (`+50`) | Headline and About match `mission.json` builders |

## Personal & Company Analytics Sync (`v1.5.0`)

| Tool | Modes & Endpoints | Stored Output |
| --- | --- | --- |
| `analytics_sync` (Personal) | `memberCreatorPostAnalytics` (`IMPRESSION`, `COMMENT`, `REACTION` complete lifetime dedup without date range), `memberFollowersCount`, `/rest/connections` | `Outcome Ledger` (`post-log`, up to `50` entries) & `analytics-snapshot` |
| `company_analytics_sync` (Adventure 2) | **API Mode** (`LINKEN_ORG_SCOPES=1`): `organizationalEntityShareStatistics` + `organizationalEntityFollowerStatistics`; **Guided Mode**: manual period `snapshot` | `company-analytics` store (up to `90` snapshots/page) feeding Adventure 2 KPIs & SVG Engagement Ring |
