# Set up Linken

macOS only. You create your own LinkedIn app and are its developer under LinkedIn's API Terms. Not affiliated with LinkedIn or Anthropic.

```mermaid
flowchart LR
  I[install + sudo ./install.sh] --> A[LinkedIn app + 2 products] --> T[token] --> K[linken-token → Keychain] --> H[Claude host config] --> S[linken_status ✅]
```

| Step | Do |
| --- | --- |
| 1. Install | Node 26 or newer. `git clone https://github.com/Colorado-Startups/linken && cd linken && npm ci` |
| 2. Install the helper | `sudo ./install.sh`: 3 root-owned files and their SHA-256. It refuses a Node your account can write, such as one from Homebrew, nvm or Volta, and never touches a token. With such a Node, install a root-owned one from [nodejs.org](https://nodejs.org/en/download) and name it: `sudo ./install.sh /usr/local/bin/node`. A Standard macOS account cannot use `sudo`, so it cannot run this step. An administrator can run it from their own account, since the files serve every account on the Mac |
| 3. Create a LinkedIn app | In the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps), create an app named without "LinkedIn" or "In", linked to a Page you administer. Pick the Page by its URL when several share a name. The Page cannot change after you save the app |
| 4. Add products | On the app's Products tab, add **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** |
| 5. Make a token | Developer Portal, Token Generator: pick `openid profile w_member_social`, then generate. Tokens last 60 days, with no refresh; repeat steps 5 and 6 to renew |
| 6. Store it | `linken-token`: paste it in the hidden dialog. It goes to your Keychain as `linken-linkedin` |
| 7. Add to your Claude host | One row of [Add Linken to your Claude host](setup-hosts.md) |
| 8. Check | Ask Claude to call `linken_status`. From 7 days before the token expires, it says so and names the fix. Rehearse with `LINKEN_DRY_RUN=1` before a live post |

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
