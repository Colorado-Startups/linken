---
name: linken-grow
description: Surface worthwhile LinkedIn allies from the member's own data export, ranked by mission alignment and relationship depth, and track follow-ups with zero scraping. Use when asked who to reconnect with, find allies in existing connections, or grow the mission network.
---

# Grow worthwhile allies from your own export

Everything stays local on the member's own export (`Connections.csv`, `messages.csv`, `Endorsement_Received_Info.csv`). Linken never crawls or scrapes profiles.

```mermaid
flowchart LR
  L[archive_load] --> G[people_suggest] --> D[human reviews starter] --> R[reply_open or manual outreach] --> M[people_mark ally/contacted/skipped]
```

| Step | Do |
| --- | --- |
| 1. Load | `archive_load` (plus optional `mission.json` or `LINKEN_RATER` overlay for mission/vision/product keywords) |
| 2. Suggest | `people_suggest`: returns ranked allies already in your export with reasons and a concise human catch-up starter |
| 3. Review | Show suggestions to the member; never auto-send or automate connection invites |
| 4. Mark | `people_mark`: record `ally`, `contacted`, or `skipped` so future calls do not repeat names |

| Rule | Why |
| --- | --- |
| Own export only (`Connections.csv` + local signals) | Zero scraping, zero LinkedIn policy risk |
| Excluded automatically: `REMOVE` rows, removed/skipped connections, and already-marked URLs | Respects pruning and user decisions |
| `StateCorruptError` stops on a broken `grow-state` record | Never silently overwrites prior follow-up marks |
