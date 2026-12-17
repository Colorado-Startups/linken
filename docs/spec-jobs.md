# Linken spec: jobs

Sections 1 and 2 of the [spec](../SPEC.md). Sections 3 and 4 stay there.

## 1 · Who it is for

| Person | Wants |
| --- | --- |
| 👤 A LinkedIn member | Posts and replies in their own voice, with less time spent |
| 💬 A member whose posts get comments | Every comment answered, worked like a task board |
| 🧹 A member with a messy network | Fewer spam connections, with nobody who matters removed |
| 👥 A member who wants to grow | A short list of people worth knowing, drawn from their own data |
| 🛠️ A builder | A small, readable MCP server to learn from or extend |

## 2 · The jobs

```mermaid
flowchart LR
  subgraph Post["✍️ Post & Analytics"]
    P1[Draft + Score] --> P2{👤 Click?} --> P3[LinkedIn API] --> P4[analytics_sync]
  end
  subgraph Inbox["📥 Inbox"]
    I1[Your export] --> I2[Next thread] --> I3[Draft reply] --> I4{👤 Click?} --> I5[Opens in LinkedIn]
  end
  subgraph Replies["💬 Replies & Arena"]
    R1[API or links] --> R2[Board + comment_analyze] --> R3[Draft reply] --> R4{👤 Click?} --> R5[LinkedIn API]
  end
  subgraph Clean["🧹 Clean up & Groups"]
    C1[Your export] --> C2[Rate + Profile] --> C3[Remove / Review, paced]
  end
  subgraph Grow["👥 Grow & RPG HUD"]
    G1[Your export] --> G2[Suggest allies + Game HUD] --> G3{👤 You act}
  end
```

| Job | Tools | Reads | Writes |
| --- | --- | --- | --- |
| ✍️ Post | `post_analyze`, `post_publish`, `comment_create`, `comment_analyze` | Your draft or comment | A post or comment, only after your click |
| 📊 Analytics | `analytics_sync` | Live creator metrics (`memberCreatorPostAnalytics`, `memberFollowersCount`) | Updates `analytics-snapshot` and Outcome Ledger |
| 📥 Inbox | `inbox_next`, `inbox_mark`, `reply_open` | Your data export | A local mark; the reply opens for you to send |
| 💬 Replies | `replies_sync`, `replies_add`, `replies_next`, `replies_mark`, `comment_create` | Comments on your posts and replies: API where allowed, else links you paste | A local mark; reply posts only after your click |
| 🧹 Clean up | `connections_summary`, `connections_list`, `connections_next`, `connections_check`, `connections_check_list`, `connections_mark` | Your data export, the live profile card you open | A local mark; you remove in LinkedIn, paced |
| 🛡️ Groups | `groups_list`, `groups_check`, `groups_mark` | Your own group member cards, paced | A local mark; you act in LinkedIn |
| 👥 Grow | `people_suggest`, `people_mark` | Your data export only | A local mark; profile opens and you send the invite |
| 🎮 Game HUD | `game_state`, `game_quests`, `game_topvoice`, `game_guide`, `game_act` | Schema v3 RPG engine, Codex guides, documented 13+ host recipes | Quests, Hero XP, and Outcome Ledger in SQLite |
| ⚙️ Setup | `archive_load`, `linken_status` | `~/.linken` | Local SQLite DB; nothing on LinkedIn |
