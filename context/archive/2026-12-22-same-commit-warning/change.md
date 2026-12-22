---
status: archived
roadmap_item: null
---

# Change: same-commit-warning

Source: issue #178 (review loop). Important: nothing said that base and revision resolved to the same commit, so an empty comparison looked like a pass.

Scope: `src/report/markdown.ts`, `src/commands/check.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
