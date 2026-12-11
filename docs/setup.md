# Set up Linken

Local-first macOS setup (Keychain + trusted helper). You use your own LinkedIn app or token under LinkedIn's API Terms. Not affiliated with LinkedIn or Anthropic.

```mermaid
flowchart LR
  I[install + ./install.sh] --> A[LinkedIn app + products] --> T[token] --> K[linken-token → Keychain] --> H[8 AI host configs / .mcpb] --> S[linken_status ✅]
```

| Step | Do |
| --- | --- |
| 1. Install | Node 26 or newer. `git clone https://github.com/Colorado-Startups/linken && cd linken && npm ci` |
| 2. Install the helper | `./install.sh` (installs to `~/.local`, supporting Homebrew, nvm, and Volta with zero `sudo`). Add `sudo ./install.sh --hardened` for a shared root-owned `/usr/local` install, or `npm run bundle:plugin` for the universal `.mcpb` / Agent Plugins 1.0.0 bundle (`dist/`) |
| 3. Create a LinkedIn app | In the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps), create an app named without "LinkedIn" or "In", linked to a Page you administer. Pick the Page by its URL before saving |
| 4. Add products | On the app's Products tab, add **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** (or **Community Management API** if vetted; `r_basicprofile` tokens resolve via automatic `/v2/userinfo` `403` -> `/rest/me` fallback) |
| 5. Make a token | Developer Portal, Token Generator: pick `openid profile w_member_social`, then generate. Self-serve tokens last 60 days, with no refresh; repeat steps 5 and 6 to renew |
| 6. Store it | `linken-token`: paste the token in the hidden dialog. It saves to macOS Keychain as `linken-linkedin` |
| 7. Add to your AI host | Follow one verified recipe (Devin, Claude, Antigravity, Zed, OpenCode, Goose, Ollama, M365 Copilot) in [Add Linken to your AI host](setup-hosts.md) |
| 8. Check | Call `linken_status` (warns automatically 7 days before expiry) and `npx linken ui` for the sunlit Lightbringer's Realm HUD. Rehearse with `LINKEN_DRY_RUN=1` first |

## ✅ First live use

| Check | When |
| --- | --- |
| 👤 The approval dialog shows the draft | First `LINKEN_DRY_RUN=1` run, then the first post |
| 🖼️ Image and PDF upload | The first of each |
| #️⃣ Hashtags and brackets show as written | The first post with them |
| 🪪 You are the post's author | The first post |

## ⬆️ From Linken 1.2

No step. The first start moves Linken's own files into one database.

| Linken 1.2, in `~/.linken` | Now |
| --- | --- |
| `connections.json`, `removals.json`, `inbox.json`, `inbox-marks.json`, `replies.json`, `grow-state.json`, `group-events.json`, `post-log.json`, `ledger.jsonl` | Moved into `linken.db` (600). Each file is renamed `<name>.imported`, so you can delete it once you trust the move |
| `voice.md`, `mission.json`, `rater.json`, `groups.json`, the halt file | Unchanged: still files you edit |
| A file that is not readable JSON | Nothing moves. The error names the file; fix or delete it and the next call moves everything |

## ⬆️ From Link 0.2.0

Linken reads only its new names, so each old one needs a step.

| Link 0.2.0 | Linken | Step |
| --- | --- | --- |
| Plugin `link@link` | `linken@linken` | `/plugin marketplace remove link`, then the plugin row in [hosts](setup-hosts.md) |
| `/usr/local/bin/link-linkedin`, `link-token`, `/usr/local/lib/link/` | `linken-linkedin`, `linken-token`, `/usr/local/lib/linken/` | Step 2. The old files stay until you delete them |
| Keychain item `link-linkedin` | `linken-linkedin` | Steps 5 and 6, then delete the old item in Keychain Access |
| Data folder `~/.link` | `~/.linken` | Move its files, or set `LINKEN_HOME` |
| `LINK_` variables in a host config | `LINKEN_` | Rename each one |
