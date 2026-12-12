# The trusted helper: guarantees

Part of [the trusted helper](README.md).

Tests: [helper.test.ts](../tests/helper.test.ts) (H), [launcher.test.ts](../tests/launcher.test.ts) (L), [token.test.ts](../tests/token.test.ts) (T), [install.test.ts](../tests/install.test.ts) (I).

| Guarantee | Test |
| --- | --- |
| Token goes only to `api.linkedin.com` and `www.linkedin.com`; no redirects | H "host pinning", "a refused host exits 2", "a redirect is not followed" |
| 3 caller headers at most, never `Authorization` | H "header allowlist", "a caller-supplied Authorization is rejected" |
| Every write and file upload needs Publish; Cancel is the default; 120 s silence is a no | H "the gate", "not approved", "askHuman runs /usr/bin/osascript", "askHuman on Linux uses zenity --question --default-cancel", "askHuman on Linux falls back to /dev/tty" |
| Any approver (the OS dialog or a host app's Publish window) gets the same title and message; only `true` within 130 s is a yes, and a host cannot lengthen the wait | H "a host app's approver gets the dialog's own title and message", "only true in time is a yes", "a host cannot lengthen the wait" |
| Only reads and upload registrations skip the dialog | H "a read and an upload registration are sent without a dialog" |
| Post text is a dialog argument, never script | H "the dialog arguments" |
| Token never on stdout, stderr or a command line | H "the token never appears in the output", "run as a program"; L "the token variable is in no command's arguments"; T "a good token goes to security on stdin", "Linux secret-tool receives token on stdin", "Linux without secret-tool stores chmod 600 token" |
| Node gets `HOME`, the token, and optional Linux display/XDG session vars only (macOS adds `__CF_USER_TEXT_ENCODING` itself); the spec arrives unchanged | L "the launcher hands Node the token through a pipe", "the launcher forwards Linux display and XDG session variables" |
| The launcher is the reviewed five lines, and executable | L "the launcher is the reviewed five lines" |
| The installer refuses a Node the member can write before it runs it, by its real path and its folder; a named Node gets the same checks; a write test that cannot run is a refusal | I "a Node the member can write is refused, and it is never run", "the real path decides", "the folder decides too", "a named Node gets the same checks", "a write test that cannot run is a refusal", "Linux user mode installs into user dirs", "Linux hardened mode uses root group" |
| A bad token starts nothing or stores nothing | L "an empty token…"; T "a cancel, an empty answer or a bad character" |

## In a Worker

Linken Pro's server imports `run()` into a Cloudflare Worker ([README](README.md#host-mode-a-cloudflare-worker)). These hold there too.

| Guarantee | Test |
| --- | --- |
| `run()` needs no Node: no import, no top-level await, no `process` or `Buffer` | H "no import of any kind", "with no process and no Buffer" |
| `run()` calls `fetch` on its own, never as a method, as a Worker's `fetch` requires | H "run() calls fetch on its own" |
| `run()` reads `LINKEDIN_ACCESS_TOKEN` from env and no other key | H "run() reads LINKEDIN_ACCESS_TOKEN from env and no other key" |
| Host pinning, the header allowlist, no redirects, the gate, the 130 s cap and the scrub are the same code | H, the rows above |
| The same paths under workerd itself | Linken Pro's server tests |

The launcher (L), token tool (T) and installer (I) rows do not apply in a Worker. Linken Pro's server design restates each one for the Worker.
