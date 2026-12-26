# Linken spec

🎯 Your LinkedIn, run through your chosen AI host. Nothing posts until you click.

This page says what Linken is, what it does, and what it will not do.

| Part | Where |
| --- | --- |
| 1 · Who it is for, 2 · The jobs | [Spec: jobs](docs/spec-jobs.md) |
| 3 · Rules that never bend, 4 · Out of scope | This page |
| 5 · How it is built, 6 · Done means | [Spec: build](docs/spec-build.md) |
| Acceptance index for the three large workstreams | This page, below |
| How to start | [README](README.md) |
| The clean-up rules | [How it decides](docs/decide.md) |

## 3 · Rules that never bend

| # | Rule | Enforced by |
| --- | --- | --- |
| 1 | 👤 Every post and comment waits for your click in the approval dialog | `trusted/linken-linkedin` dialog |
| 2 | 🛑 The halt file `~/.linken/halt` stops every LinkedIn write and the next removal | `src/connections.ts` |
| 3 | ⏱️ Daily and sitting caps, with random 15 to 45 second gaps. A cap can go down, never up | `src/connections.ts`, [clean-up guide](docs/connections.md) |
| 4 | 🔎 The live profile page decides a removal. The export only suggests | `src/levels.ts` |
| 5 | 🏠 The token stays inside the credential boundary of the runtime owner: the local platform secret store or documented chmod-600 fallback on a device, or a secret controlled by the deployment owner in a hosted runtime. Local data stays in `LINKEN_HOME`; hosted state stays in that owner's deployment. Nothing leaves that boundary but the API call you approved | `trusted/`, `install.sh`, `src/host.ts` |
| 6 | 🧪 `LINKEN_DRY_RUN=1` rehearses every write with no LinkedIn call. Dev sessions always use it | `src/session.ts`, `src/linkedin.ts` |
| 7 | 🙈 No member data in this repo: fixtures are fictional | `tests/privacy.test.ts` |

### 👥 Grow

| Rule | Detail |
| --- | --- |
| 📦 Source | Only your own export: invitations you received, people who wrote to you, people you wrote to but never connected with |
| 🙅 Never | No search of LinkedIn, no stranger lists, no bought data |
| 👤 You act | Linken opens the profile. You send the invite in LinkedIn |
| ⏱️ Pace | Same halt file and daily caps as clean-up |
| 🧭 Fit | Ranked by your `mission` and `places` words in `~/.linken/rater.json` |

## 4 · Out of scope

| Not doing | Why |
| --- | --- |
| 🤖 Posting on a schedule, or without a click | A post is the member's own act |
| 📨 Sending messages or invitations for you | `reply_open` and Grow open LinkedIn for you; you press send |
| 🕷️ Scraping other people's profiles in bulk | Only the one page you open is read, one at a time |
| ☁️ A Colorado-hosted service | Colorado Startups hosts no token or member data. A local install stays on the member's device; any remote deployment runs only in infrastructure its owner controls |
| 📈 Growth hacks (engagement pods, auto-likes) | They break LinkedIn's terms and the member's trust |

## Acceptance index

Durable public acceptance for the three large workstreams. Every state is an explicit requirement or a dated fact, never a claim rounded upward. `Merged` means merged into this repository's default branch in unreleased source; nothing here is released until the release gates below prove it.

### Snapshot history

Merged primitives (`#286` to `#292`, `#293` via PR `#312`, and S2 via PR `#314`, shipped in `v1.6.1`):

| Primitive | Requirement it must keep satisfying |
| --- | --- |
| Capture time and completeness | Every capture records explicit capture time and completeness |
| Source classification | Unknown, empty, and ambiguous sources stay distinct; no false baseline (`#293`) |
| Duplicates and retry | An exact retry by the original importer neither duplicates rows nor refreshes age |
| Histories | Follower and connection histories stay separate |
| Observed diffs | First baseline is complete; Pair versus Partial is recorded; a missing row is not a disconnect and no causal inference is drawn |
| Side effects | No snapshot-derived removal, no XP side effects, marks and notes retained |
| Recovery inspection | Fresh, stale, unknown, and host-clock states stay distinct; no future destruction through inspection |
| Guarded manual abandonment | Explicit abandonment of one stale manual-paste open import only, rechecking raw `load_saving`, owner, source, state, recovery metadata, generation/revision/count, and age in one transaction with bounded indexed cleanup (PR `#314`) |

Open contracts:

| Contract | State | Acceptance requirement |
| --- | --- | --- |
| [S1 · Diagnose and resume an interrupted import](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=339185607) | Primitives in `v1.6.1` (`3f419e6`); clean tarball, Node (`44/44`), and local `workerd` (`2026-12-17`) verified; contract open pending buyer UI proof | Read-only inspection shows the source, reliable progress, and whether the original importer can retry, without exposing ownership identifiers; corrupt, future, legacy, and inconsistent records remain unknown; no mutation through inspection |
| [S2 · Abandon an eligible manual import](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737365) | Core primitive in `v1.6.1` (`3f419e6`, PR `#314`); clean tarball, Node (`44/44`), and local `workerd` (`2026-12-17`, `16/16` refusals + `300`-row DO-eviction abandon) verified; contract open pending buyer UI proof | An authorized importer abandons one eligible manual import only; the transaction rechecks owner, source, state, generation/revision, count, age, and raw save marker; refusal changes nothing; no age-only sweeper |

### Release proof

| Gate | State | Acceptance requirement |
| --- | --- | --- |
| [R1 · Identify and exercise the installable candidate](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=339185571) | Done (PR `#333`, `f26af54`; `1.6.0` candidate verified across `44` tools, `8` skills, `17` host recipes, judged Linux CPU budgets, and `Linken App` `workerd` old-core refusal + 44-tool path; no tag or publish yet) | A clean pack and install reports the intended version and real tools/skills; released `v1.5.2` carries 38 tools while current source carries 44, so the selected artifact is measured, not assumed; real advertised host/OS handshakes, not recipes; exercises valid-empty versus unreadable archive, manual paste/retry, separate histories, baseline, bounded pair pagination, and old-core refusal; paste/history regression already implemented in source is exercised, not newly built |
| [R2 · Deliver a runnable free Linux game](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737375) | Done (`v1.6.1`, `3f419e6`, `linux-release` `51853444114` `12` assets / `11/11` checksums incl. `.mcpb`, `linux-walkthrough` `51854673746` `16/16` pass across `flatpak,deb,appimage` with `mode=600` and non-blank HUD; `#336`/`#337` closed; `#339` open for decorative video loops) | From a clean Linux environment a user installs, launches, plays, updates or recovers, and removes it by the documented route; `.mcpb` packaging, a Worker health-smoke, or successful packaging alone do not satisfy this gate |
| [R3 · Install from npm and discover the same version in Registry](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737387) | Open requirement | After a frozen, proven identity with no retag: `npm view @colorado-startups/linken@<version>` resolves and a clean install initializes; then `io.github.Colorado-Startups/linken` resolves in the Official MCP Registry at that exact version; no Registry claim before npm resolves |

### Portability

| Contract | State | Acceptance requirement |
| --- | --- | --- |
| [P1 · Establish eligibility and consent](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=343786379) | Open requirement, not implemented | Rechecks the official third-party route, EEA rule, verified business/Page association, the actual `r_dma_portability_3rd_party` grant, supported OAuth, consent, and revocation; demonstrates eligible and unavailable outcomes; official routes only, never scraping |
| [P2 · Import an authorized official baseline](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737368) | Planned | Ingests one documented domain into bounded, provenance-labelled observations; valid, partial, malformed, duplicate, and retry cases pass; no change to marks/notes; no fabricated completeness |
| [P3 · Apply changes only within consent](https://github.com/orgs/Colorado-Startups/projects/9?pane=issue&itemId=344737370) | Planned | Resumes a changelog inside the documented consent window, stops at expiry or revocation, and explains the manual fallback; no unlimited history, no inference of disconnect or unfollow |

## 7 · Changing this spec

A substantive change to the core safety rules in sections 3 or 4 is a vision change and needs its own pull request with maintainer approval in [MAINTAINERS.md](MAINTAINERS.md). Routine factual or status updates merge in normal pull requests.
