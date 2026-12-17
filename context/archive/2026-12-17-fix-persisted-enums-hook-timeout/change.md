---
status: archived
roadmap_item: null
---

# Change: fix-persisted-enums-hook-timeout

Source: issue #166. The `beforeAll` of `test/layers/persisted-enums/persisted-enums-layer.test.ts` overran the
10 s default hook timeout once in the `gates (Node 22)` job on master (be3cdf5); the file passes locally in seconds.

Scope: the shared test fixture helper `test/helpers/git-repo.ts` and `vitest.config.ts`.
Out of scope: source code under `src/`; releasing.

## Notes
- frame skipped: the issue states the problem and the evidence.
