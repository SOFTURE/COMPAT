---
status: archived
roadmap_item: null
---

# Change: submodules-and-test-clocks

Source: issue #178 (review loop). Minor findings of review round 2: a submodule matched by a wide glob failed the layer that read it, and a few tests compared elapsed time.

Scope: `src/git/ref-tree.ts`, tests of git, process and openapi.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI.
