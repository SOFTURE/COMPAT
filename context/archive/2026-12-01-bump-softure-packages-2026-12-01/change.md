---
status: archived
roadmap_item: null
---

# Change: bump-softure-packages-2026-12-01

Source: the nightly package-update routine (`routines/package-updates.md`).

Scope: `@softure-ai/skills` 0.41.2 -> 0.42.1 (`package.json`, lockfile, the doctor pin in
`.github/workflows/ci.yml`, the managed block in `AGENTS.md`, a regenerated `context/state.json`), and a security
bump of `zod` 4.6.5 -> 4.6.7 for the high advisory GHSA-mrhx-c7xc-m3w5 (fixed in 4.6.6).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a dependency bump; the package diff 0.41.2 -> 0.42.1, the zod advisory, the installer output and
  the doctor and audit runs are the research (plan.md).
