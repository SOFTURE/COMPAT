# Research: ci-usage-report

Measured 2027-01-02 07:00 UTC with `scripts/measure-ci-usage.ts` (minutes rounded up per job, as GitHub bills).

## Usage

| Window (UTC) | Jobs | Minutes |
| --- | ---: | ---: |
| 2026-12-26 07:00 to 2027-01-02 07:00 (last 7 days) | 73 | 121 |
| 2027-01-01 00:00 to 2027-01-02 07:00 (since 1 January) | 12 | 21 |
| 2026-12-19 to 2026-12-26 (busy week, 51 merges) | 631 | 1045 |
| 2026-12-12 to 2026-12-19 | 110 | 162 |
| 2026-12-05 to 2026-12-12 | 48 | 72 |
| 2026-11-28 to 2026-12-05 | 34 | 52 |

Every job runs on `ubuntu-latest`; nothing here runs on Ubicloud. The repository is public, so standard GitHub-hosted
runners are free: **the cost is $0**. At the private-repository rate the last 7 days would be $0.73, the busy week about $6.

| Workflow | Job | Last 7 days: jobs / min | Since 1 January: jobs / min | Busy week: jobs / min |
| --- | --- | ---: | ---: | ---: |
| CI | gates (Node 22) | 12 / 26 | 2 / 5 | 111 / 238 |
| CI | gates (Node 24) | 12 / 26 | 2 / 4 | 111 / 232 |
| codeql (default setup) | Analyze | 13 / 23 | 2 / 4 | 70 / 140 |
| SOFTURE COMPAT - RELEASE | validate | 6 / 16 | 1 / 3 | 54 / 109 |
| CI | action (self-test) | 12 / 12 | 2 / 2 | 111 / 137 |
| CI | context-doctor | 12 / 12 | 2 / 2 | 111 / 126 |
| roadmap-sync | roadmap-sync | 6 / 6 | 1 / 1 | 54 / 54 |
| SOFTURE COMPAT - RELEASE | three publish jobs | 0 / 0 | 0 / 0 | 9 / 9 |

## Why
- **The same tree is tested five times.** A merge runs the gates twice on the pull request (Node 22, 24), twice on
  the push to `master` and once in `validate`. In the last 7 days 6 of 6 merge commits had exactly the tree of their pull
  request head; in the busy week 50 of 51.
- **`validate` runs the full gates when there is nothing to release:** 6 of 6 runs in the last 7 days, 51 of 54 in the
  busy week.
- **Trigger:** all six merges of the last 7 days are bumps of `@softure-ai/skills`, about 20 minutes each.
- **No cache for oasdiff:** `go install` compiles it for 27 to 31 s in every gates and `validate` job, about a quarter of
  the job (2027-01-02 runs).
- **Not a cause here:** re-runs (0 min), missing `concurrency` (CI cancels superseded runs), oversized runners,
  schedules (only CodeQL, weekly), changes in `context/` or docs alone (0 merges in both weeks).

## Existing mechanism
`@softure-ai/skills` 0.58.0 (the latest) has no usage report. SOFTURE/SKILLS#167, open, asks for one.

## Prices and runner
- GitHub: https://docs.github.com/en/billing/reference/actions-runner-pricing; Ubicloud: https://www.ubicloud.com/docs/about/pricing.
- `ubuntu-slim` (1 vCPU, 15 min limit) is the smallest GitHub-hosted runner, free in public repositories.
