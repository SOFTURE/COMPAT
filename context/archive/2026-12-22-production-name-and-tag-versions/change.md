---
status: archived
roadmap_item: null
---

# Change: production-name-and-tag-versions

Source: issue #178 (review loop). Minor findings of review round 2: `init` could take `preprod` for production, and `since` read the digit of a tag prefix such as `b2c-` as the version.

Scope: `src/resolve`, `src/commands/init-selection.ts`, `src/layers/behaviour/config.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI.
