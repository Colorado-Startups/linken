# AGENTS.md: Linken

Instructions for coding agents and contributors working in `Colorado-Startups/linken`. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) first.

| Topic | Rule |
| --- | --- |
| Scope | Local MCP server that publishes to LinkedIn as the signed-in member through LinkedIn's official REST API (`Apache-2.0`) |
| Live LinkedIn calls | Never make live LinkedIn API calls from a dev session; use `LINKEN_DRY_RUN=1`. A live post or comment is the member's own act |
| Runtime & Checks | Node `>=26`. Run `npm test` (`node --test "tests/*.test.ts" && node --test "tests/solo/*.test.ts"`). Build scripts: `npm run build:npm`, `npm run build:ui`, `npm run sample` |
| Shipping | Branch off `main`, commit with `git commit -s` (DCO), push, and open a pull request. Never push directly to `main` |
| Public repo hygiene | Never commit tokens, credentials, personal data, or private repo names |
| Security | Report vulnerabilities privately via [`SECURITY.md`](SECURITY.md) |
| Writing | Plain English, concise tables/diagrams, zero em dashes or spaced en dashes |
