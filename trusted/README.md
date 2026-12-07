# The trusted helper

`linken-linkedin` is the one program that uses the LinkedIn token and shows the approval dialog. Threats and controls: [THREAT-MODEL.md](../THREAT-MODEL.md).

```mermaid
flowchart LR
  K[(Keychain)] -->|token| L[launcher<br/>shape check, env -i] -->|fd 3| H[linken-linkedin.mjs]
  S[Linken server] -->|spec on stdin| H
  H -->|dialog: Publish?| A[api.linkedin.com]
  H -->|result on stdout, no token| S
```

| Question | Answer |
| --- | --- |
| Why separate | Code in a checkout can be edited to leak the token or skip the dialog |
| Why trusted | Root-owned files outside any checkout. Node built-ins only, no import from `src/` |
| Token source | `LINKEDIN_ACCESS_TOKEN` from the key tool that starts it; it never enters the MCP server |
| Server side | With the token in its environment, every tool errors. Children get `HOME`, `USER`, `LOGNAME`, `PATH`, `TMPDIR` only |

## Host mode: a desktop app

A desktop app (Linken Pro) can hold the token in place of the launcher. It imports `run()` from [linken-linkedin.mjs](linken-linkedin.mjs) and passes its own Publish window as `approve`. The Linken server reaches it through `LINKEN_HOST`.

```mermaid
flowchart LR
  O[(OS password store)] -->|token, per request| R["run() in the app"]
  S[Linken server] -->|spec over a local socket| R
  R -->|Publish window| A[api.linkedin.com]
  R -->|result, no token| S
```

| What the token can reach | How |
| --- | --- |
| `api.linkedin.com` and `www.linkedin.com`, over https, and nothing else | The same `run()`: host pinning, the header allowlist, no redirects |
| Never the server | Specs and results cross the socket; the token does not. With the token in its environment the server errors |
| Never a write without the member | Every write and upload waits for Publish; silence for 130 s is a no, enforced by `run()` itself |
| Where it rests | The OS password store: Keychain on macOS, DPAPI on Windows, the Secret Service on Linux. The app refuses to store it where none exists |

## Install (`sudo ./install.sh`)

| Source | Target | Mode |
| --- | --- | --- |
| [linken-linkedin](linken-linkedin) (the launcher) | `/usr/local/bin/linken-linkedin` | root 755 |
| [linken-linkedin.mjs](linken-linkedin.mjs) | `/usr/local/lib/linken/linken-linkedin.mjs` | root 644 |
| [linken-token](linken-token) (hidden dialog → Keychain) | `/usr/local/bin/linken-token` | root 755 |

`install.sh` refuses a Node the member can write, and it tests that before it runs that Node. It takes a root-owned Node as its argument: `sudo ./install.sh /usr/local/bin/node`. The launcher refuses a token outside `A-Za-z0-9._:+/=-` (exit 4); its other checks are in [GUARANTEES.md](GUARANTEES.md).

## Contract

| Part | Shape |
| --- | --- |
| Spec (stdin) | `{ "method", "url", "headers", "json" }`, or `"file": "/absolute/path"` in place of `json` |
| Result (stdout) | `{ "status", "headers", "body" }`; headers `x-restli-id`, `location`, `content-type`, `x-li-uuid` only |
| Failure | `{ "error": "..." }` |

| Exit | Meaning |
| --- | --- |
| 0 | Sent; the HTTP status is in the result |
| 2 | Bad spec, refused host or header |
| 3 | Not approved: nothing sent |
| 4 | No token, or a misshapen one |
| 5 | Network error |

## Guarantees

Each guarantee and the test that proves it: [GUARANTEES.md](GUARANTEES.md).

## Limits

The dialog shows up to 3,000 characters, then the length, and waits 120 seconds before timing out (network requests time out at 30 seconds). As a program it is macOS only: without `/usr/bin/osascript` every write or upload is refused. On Windows and Linux a host app shows the prompt. The untested real dialog is an accepted risk in [THREAT-MODEL.md](../THREAT-MODEL.md).
