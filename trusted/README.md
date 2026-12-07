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
| Why trusted | Root-owned files outside any checkout. No import at all: Node built-ins load where they are used, and nothing comes from `src/` |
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

## Host mode: a Cloudflare Worker

Linken Pro's server runs in a Worker on the buyer's own Cloudflare account. It imports `run()` and passes the desktop app's Publish window, reached over the app's WebSocket, as `approve`.

```mermaid
flowchart LR
  T[(Worker secret)] -->|token, per call| R["run() in the Worker"]
  M[MCP tool in the Worker] -->|spec| R
  R -->|title and message| P[Publish window in the app]
  R -->|https| A[api.linkedin.com]
  R -->|result, no token| M
```

| What the token can reach | How |
| --- | --- |
| `api.linkedin.com` and `www.linkedin.com`, over https, and nothing else | The same `run()`: host pinning, the header allowlist, no redirects |
| Never a tool, a response or a log | `run()` reads `LINKEDIN_ACCESS_TOKEN` and no other key of the env it gets. It scrubs the token from its own output |
| Never a write without the member | Every write and upload waits for Publish. Silence for 130 s is a no, enforced by `run()` itself |
| Where it rests | A `secret_text` binding on the buyer's Worker. Cloudflare shows no secret's value after it is set, in Wrangler or the dashboard ([Secrets](https://developers.cloudflare.com/workers/configuration/secrets/), read 2026-12-07) |
| Who can change the gate | Anyone with Workers write access on the buyer's Cloudflare account can deploy other code beside the token. On a Mac, root decides that. In a Worker, that account does |

| What `run()` needs from the runtime | Detail |
| --- | --- |
| Web standards only | `fetch`, `Headers`, `Response`, `AbortSignal.timeout`, `setTimeout`. No `process`, no `Buffer`, no Node built-in |
| A `fetch` it can call on its own | `run()` never calls `deps.fetch(...)` as a method, so a Worker can pass its own `fetch` as it is |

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
