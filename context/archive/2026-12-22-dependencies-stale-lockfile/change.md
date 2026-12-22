---
status: archived
roadmap_item: null
---

# Change: dependencies-stale-lockfile

Source: issue #178 (review loop). A manifest bumped above its own lockfile gave no finding, although a restore that is not locked ships the declared version.

Scope: `src/layers/dependencies/resolve-lockfiles.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case by running the readers on a small input.
