# Safety Gates and Schema

No personal post, comment, media upload, or Company Page write reaches LinkedIn without an explicit human action on the exact text (`trusted/GUARANTEES.md`, `THREAT-MODEL.md`).

```mermaid
sequenceDiagram
  participant AI as AI App (Cloudflare Model / MCP)
  participant MCP as Linken Server (src/server.ts)
  participant Halt as Halt, Pace & LINKEN_GATES
  participant Helper as Trusted Helper (trusted/linken-linkedin.mjs)
  participant OS as Approve Dialog (macOS / Linux)
  participant LI as LinkedIn REST API

  AI->>MCP: post_publish / company_post_publish / comment_create
  MCP->>Halt: Check ~/.linken/halt, daily/sitting caps, org scopes & gates
  Halt->>Helper: JSON request spec (stdin, zero token in MCP server)
  Note over Helper,OS: macOS: /usr/bin/osascript (Cancel default, 120s)<br/>Linux GUI: zenity --default-cancel or kdialog (type PUBLISH)<br/>Linux Headless: /dev/tty prompt (type PUBLISH, 120s)
  Helper->>OS: Title + Target + Author + Media + Exact Text (max 3,000 chars)
  OS-->>Helper: Explicit Publish approval (130s hard ceiling)
  Helper->>LI: HTTPS POST only to api.linkedin.com / www.linkedin.com
```

## Free Linux OSS & Hardened Security Matrix (`$0` Apache-2.0)

| Component | macOS | Linux (`$0` Free OSS) | Guarantee (`trusted/GUARANTEES.md`) |
| --- | --- | --- | --- |
| **Installer (`./install.sh`)** | `~/.local` user mode (Homebrew/nvm/Volta) or `sudo --hardened` (`/usr/local`, `root:wheel`) | `~/.local` user mode (`$0`, no `sudo`) or `sudo --hardened` (`/usr/local`, `root:root`) | Hardened mode verifies Node `>= 26` is not member-writable via `realpath` & parent dir |
| **Token Store (`linken-token`)** | Keychain item `linken-linkedin` via `/usr/bin/security -i` (`osascript` hidden prompt) | `secret-tool` (Secret Service via stdin) or `${XDG_CONFIG_HOME:-$HOME/.config}/linken/token` (`chmod 600` in `700` dir, zero symlinks) | Hidden entry (`zenity --entry --hide-text`, `kdialog --password`, or `/dev/tty` `stty -echo`) |
| **Human Publish Gate (`askHuman`)** | `/usr/bin/osascript` (`Cancel` default, `120s` timeout) | `zenity --question --default-cancel` or `kdialog --inputbox` (`PUBLISH`), or `/dev/tty` (`PUBLISH`, `120s`) | Forwards `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `C.UTF-8` |
| **Server & Helper Boundary** | `LINKEDIN_ACCESS_TOKEN` banned in MCP server env (`refuseToken`) | Same `refuseToken` + `LINKEN_DRY_RUN=1` zero-write rehearsal | Host pinned to `api.linkedin.com` & `www.linkedin.com`, zero redirects, `3` caller headers max |

## Schema v3 SQLite Tables (released `v1.5.2`)

The table below is preserved as released in `v1.5.2` (`src/state.ts`, `src/game.ts`, `src/store.ts` at that tag). Unreleased source is Schema v4 with snapshot-history state; read the actual [`src/state.ts`](https://github.com/Colorado-Startups/linken/blob/main/src/state.ts) in the selected artifact rather than this table for current source.

| Table(s) | Purpose | Performance / Budget |
| --- | --- | --- |
| `meta`, `docs`, `ledger`, `files` | Schema `3` metadata, JSON boards (`post-log`, `company-posts`, `company-comments`, `company-analytics`, `analytics-snapshot`), audit ledger, Worker-backed user files | Atomic `sql.transaction` per write |
| `connections`, `events` | Export connections + `5` covering indexes + local-date pace & removal audit log | `< 5 ms` query budget at `5,000+` connections |
| `inbox`, `inbox_marks` | Export message threads & triage state | Indexed `(last DESC, seq, id)` |
| `game_profile`, `game_beacons`, `game_quests`, `game_events` | Hero class, `4` stats, Hearts (`5/5`), 90m Golden Hour, ISO week cadence, `3` UTC daily quests | `< 1.5 ms` SQL transaction |

## LinkedIn ToS & Compliant API Boundaries

| Lane | Capability & Scope | Policy Verdict |
| --- | --- | --- |
| **Self-Serve API + `/rest/me` Fallback** | `GET /v2/userinfo` with `403` -> `GET /rest/me` fallback, `POST /rest/posts`, image & PDF uploads via Human Publish Gate | **Allowed** (`openid`, `profile`, `w_member_social`, `r_basicprofile`) |
| **Company Page (`linken-company`, Adventure 2)** | Defaults to **Terms-safe Guided mode** (copy/media checklist + local SQLite queue & snapshots); switches to gated `transport` API mode only when `LINKEN_ORG_SCOPES=1` | **Allowed** (`Guided` default prevents unapproved org writes) |
| **Community Management API (`analytics_sync`)** | `memberCreatorPostAnalytics` (complete `IMPRESSION` + `COMMENT` + `REACTION` dedup), `memberFollowersCount`, `/rest/connections` | **Conditional** on the actual grant and tier of the member's own app at run time, never on a code or mode flag; this page is not evidence of any production grant |
| **Local Export Ingestion (`archive_load`)** | User-downloaded `.zip` (`Connections.csv`, `messages.csv`, `Shares.csv`) + Creator Analytics `.xlsx` | **Allowed** (zero scraping; local files only) |
| **Third-Party Data Portability** | Official third-party portability route, when actually granted | **Pending** eligibility, regional terms, and consent proof under [public card `343786379`](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=343786379); the manual export fallback is not an official sync, and no eligibility is asserted by analogy for any country |
| **Chrome DOM Driving / Scraping** | Browser extensions reading, modifying, or auto-clicking `linkedin.com` | **PROHIBITED** (UA Section 8.2) |
