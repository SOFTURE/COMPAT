---
status: archived
roadmap_item: null
---

# Change: bump-softure-packages-2026-12-17

Source: the nightly package-update routine (`routines/package-updates.md`).

Scope: security bump of the transitive devDependency `vite` 8.3.3 -> 8.3.7 (brought by `vitest`), the lowest version
that fixes the critical advisory GHSA-p4f5-76q4-ffq7 (`>=8.3.0 <8.3.7`). Lockfile only.
Out of scope: everything else; `@softure-ai/skills` is already 0.45.2 (newest on npm); releasing, tagging,
publishing or deploying.

## Notes
- research skipped: a patch bump of a dev-only transitive dependency; the audit output and the gates are the research
  (plan.md).
