# Threat model

The one asset is the member's LinkedIn token, and with it the power to post as them. Reviewed 2026-11-20.

```mermaid
flowchart LR
  subgraph U[member's account: can be changed by any process of theirs]
    C[Claude] --> S[Linken server<br/>src/, a checkout]
  end
  subgraph R[root-owned: the member cannot change it]
    H[helper + launcher<br/>/usr/local] --> N[Node, not member-writable]
  end
  K[(Keychain)] -->|token, stdin only| H
  S -->|request spec, no token| H
  H -->|member clicks Publish| L[LinkedIn API]
```

| Threat | Control | Proof |
|---|---|---|
| A prompt-injected agent posts or comments | Every write shows a macOS dialog; Cancel is the default | `tests/helper.test.ts` "the gate" |
| A session edits the server to leak the token | The server never holds it; every tool errors while it is in the server's environment | `tests/child-env.test.ts` |
| A session edits the helper (`--hardened` mode) | Root-owned in `/usr/local`, outside any checkout; user mode keeps `~/.local` outside the repo | `install.sh` |
| A swapped Node reads the token (`--hardened` mode) | `install.sh --hardened` refuses a Node the member can write, before running it; user mode allows Homebrew/nvm/Volta | issue #2, #163, `tests/install.test.ts` |
| The token on a command line (`ps`) | Launcher: fd 3 here-document; `linken-token`: `security -i` stdin | `tests/launcher.test.ts`, `tests/token.test.ts` |
| The token sent to another host | Host pinning; no redirects; 3 headers at most | `tests/helper.test.ts` |
| A message in the inbox steers the agent | Message text is returned as quoted data; Linken sends no message | `skills/linken-inbox` |
| A comment on the replies board steers the agent | Comment text and names are returned as quoted data; a reply goes out only through `comment_create` and its dialog | `skills/linken-replies` |
| A fork's PR changes trusted code | `tools/merge_policy.json`: maintainer only | `CODEOWNERS` |
| Member data committed to the public repo | A test fails on any non-`example-` profile link or export file in a tracked file | `tests/privacy.test.ts` |

| Accepted risk | Why |
|---|---|
| Same-user processes can read the Keychain item via `/usr/bin/security` | `linken-token` creates the Keychain item via `/usr/bin/security`, which macOS trusts in the item ACL; same boundary as any CLI token unless restricted in Keychain Access |
| User-mode install (`./install.sh`) shares the member's own UID | Enables Homebrew/nvm/Volta without `sudo`; use `sudo ./install.sh --hardened` with a root-owned Node for root-owned isolation |
| The real dialog is untested in CI | Tests fake `osascript`; first live use proves it (issue #3) |
