# Set up Linken

Local-first macOS and Linux setup (Keychain / Secret Service + trusted helper). You use your own LinkedIn app or token under LinkedIn's API Terms. Not affiliated with LinkedIn or Anthropic.

```mermaid
flowchart LR
  I[install + ./install.sh] --> A[LinkedIn app + products] --> T[token] --> K[linken-token -> Keychain / Linux secret] --> H[13+ AI host configs / .mcpb] --> S[linken_status]
```

| Step | Do |
| --- | --- |
| 1. Install | Node 26 or newer. `git clone https://github.com/Colorado-Startups/linken && cd linken && npm ci` |
| 2. Install the helper | `./install.sh` (works on macOS and Linux, installing to `~/.local` with zero `sudo` and supporting Homebrew, nvm, and Volta). Add `sudo ./install.sh --hardened` for a shared root-owned `/usr/local` install, or `npm run bundle:plugin` for the universal `.mcpb` / Agent Plugins 1.0.0 bundle (`dist/`) |
| 3. Create a LinkedIn app | In the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps), create an app named without "LinkedIn" or "In", linked to a Page you administer. Pick the Page by its URL before saving |
| 4. Add products | On the app's Products tab, add **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** (or **Community Management API** if vetted; `r_basicprofile` tokens resolve via automatic `/v2/userinfo` `403` -> `/rest/me` fallback) |
| 5. Make a token | Developer Portal, Token Generator: pick `openid profile w_member_social`, then generate. Self-serve tokens last 60 days, with no refresh; repeat steps 5 and 6 to renew |
| 6. Store it | `linken-token`: on macOS saves to Keychain as `linken-linkedin`; on Linux stores via `secret-tool` when available or in `${XDG_CONFIG_HOME:-$HOME/.config}/linken/token` (`chmod 600`, no symlinks). Run `linken-token --read` inside `LINKEN_HELPER_CMD` to supply the token |
| 7. Add to your AI host | Follow one of the 13+ documented recipes (Claude, OpenAI/Codex, xAI/Grok, Antigravity, Copilot, Devin, Cursor, Windsurf, Zed, OpenCode, Goose, Ollama, LM Studio) in [Add Linken to your AI host](setup-hosts.md) |
| 8. Check | Call `linken_status` (warns automatically 7 days before expiry) and `node src/cli.ts ui` for the sunlit Lightbringer's Realm HUD. Rehearse with `LINKEN_DRY_RUN=1` first |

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

## Update, Recovery, and Removal (Node / CLI / HUD Route)

For packaged Linux desktop builds (`.flatpak`, `.deb`, `.AppImage`, and AppImage FUSE fallback), see [desktop-linux/README.md](../desktop-linux/README.md).

| Task | Command or Action |
| --- | --- |
| **Update (retaining state)** | Pull or unpack the new release, run `npm ci --ignore-scripts && ./install.sh`. Your `~/.linken/linken.db` and stored token remain untouched. |
| **Recover from Halt Guard** | Inspect the reason in `~/.linken/halt`, pause if LinkedIn showed a warning, then remove `~/.linken/halt` when safe to resume. |
| **Recover from corrupt JSON** | Read the file named by `StateCorruptError`, fix or remove that JSON file, and rerun the command. |
| **Recover from missing/symlink token** | `linken-token --read` exits `4` when missing and `1` on symlink paths. Ensure `${XDG_CONFIG_HOME:-$HOME/.config}/linken` is a real `0700` directory and rerun `linken-token`. |
| **Remove (keep data)** | `rm -f ~/.local/bin/linken-linkedin ~/.local/bin/linken-token && rm -rf ~/.local/lib/linken` (add `sudo` and use `/usr/local/{bin,lib/linken}` if installed with `--hardened`). |
| **Remove (delete all data)** | Also remove `~/.config/linken`, `~/.linken`, and `~/.linken-sample`, then delete the `linken-linkedin` keyring entry if stored in `secret-tool` or macOS Keychain. |
