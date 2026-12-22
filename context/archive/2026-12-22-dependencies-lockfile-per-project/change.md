---
status: archived
roadmap_item: null
---

# Change: dependencies-lockfile-per-project

Source: issue #178 (review loop). Important: a lockfile of one project hid a manifest upgrade in another project without a lockfile.

Scope: `src/layers/dependencies/resolve-lockfiles.ts`, `dependencies-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
