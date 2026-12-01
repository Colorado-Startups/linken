---
name: linken-groups
description: Approve or clean up LinkedIn group join requests and existing group members locally from visible cards with pace caps and human click approval. Use when asked to review group requests or prune off-topic group members.
---

# Manage LinkedIn groups safely

LinkedIn exposes no REST API or native CSV export for group rosters. Linken evaluates each card locally against `LINKEN_HOME/groups.json` and enforces pace limits while you (or a visible browser) click Approve, Decline, or Remove.

```mermaid
flowchart LR
  L["groups_list"] --> O["Open Group Requests or Members tab"] --> C{"groups_check"}
  C -->|APPROVE or KEEP| A["Approve / Keep"]
  C -->|DECLINE or REMOVE| X["Decline / Remove (paced)"]
  C -->|REVIEW| H["Owner decides"]
  A --> M["groups_mark"]
  X --> M
  H --> M
```

| Step | Action |
|---|---|
| 1. Check pace | Call `groups_list` to load configured groups and remaining daily cap (`25/day` days 1 to 3, `50/day` days 4 to 7, `80/day` day 8+, random `15-45s` gap). |
| 2. Read card | Open the target group's `Member Requests` (`request`) or `Members` (`member`) tab in the visible browser; never scrape hidden endpoints or run background bots. |
| 3. Gate | Pass visible `headline`, `company`, `location`, `note`, `mutuals`, and `mode` to `groups_check`. |
| 4. Act & mark | Only act on `DECLINE` or `REMOVE` while `pace_ok` is true, then call `groups_mark`. On any CAPTCHA, rate warning, or error, call `groups_mark` with `action: "warning"` and stop. |
