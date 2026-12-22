---
status: archived
roadmap_item: null
---

# Change: temp-cleanup-keeps-exit-code

Source: issue #178 (review loop). Important (round 2): a temp directory that could not be removed (files a container left as another user) turned a decided gate into exit code 2.

Scope: `src/commands/check.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI.
