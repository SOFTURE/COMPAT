---
status: archived
roadmap_item: null
---

# Change: ambiguous-patterns

Source: issue #178 (review loop). Important (code scanning on the pull request): two regular expressions of this branch took exponential time on odd input, so one crafted statement or URL could hang the check.

Scope: `src/layers/sql-migrations/rules.ts`, `src/layers/client-usage/read-typescript-client.ts`, `src/layers/config/compose-environment.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: code scanning named both; every pattern of `src/`, literals and built ones, was then run through a static analyser.
