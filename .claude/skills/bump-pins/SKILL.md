---
name: bump-pins
description: Moves the Git Crafter engine pins and the Claudius and compute-crafter pack pins to their latest release tags, in one pull request. Use when any of the three publishes a new release.
compatibility: Requires gh signed in, the gh actions-lock extension, and git.
---

# Bump pins

Dependabot bumps action pins. It never reads `quality/config.json` or `.github/workflows/actions.lock`, so those move here.

| Pin | Where | Form |
| --- | --- | --- |
| Git Crafter CI | `.github/workflows/ci.yml` | The reusable workflow at a full SHA, with its `# vX` comment |
| Git Crafter pages | `.github/workflows/pages.yml` | `actions/pages@vX` by tag, locked to its commit in `actions.lock`. `.github/ci-standard.json` names the same tag in its exception |
| Claudius pack | `quality/config.json` `packs` | `Colorado-Startups/claudius@<sha>` |
| compute-crafter pack | `quality/config.json` `packs` | `SoulCraft-Org/compute-crafter@<sha>` |

| Step | Do |
| --- | --- |
| 1 | Latest tags: `gh release view -R <repo> --json tagName` for `SoulCraft-Org/git-crafter`, `Colorado-Startups/claudius` and `SoulCraft-Org/compute-crafter` |
| 2 | Each tag's commit: `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>^{}` (no `^{}` line: use the plain tag line) |
| 3 | Move each pin in the table above |
| 4 | Run `gh actions-lock`. It rewrites `actions.lock` for the new pages tag; read its diff |
| 5 | Read the release notes between the old and new tags for a renamed or removed tab id. A removed id stops the build (exit 2) and names its new tab |
| 6 | Open one pull request. Its pages run is the check: no exit 2, no new "not measured" row |

Never pin a branch name, a short SHA or an untagged commit.
