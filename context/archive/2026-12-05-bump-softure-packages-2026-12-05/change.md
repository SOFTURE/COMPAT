---
status: archived
roadmap_item: null
---

# Change: bump-softure-packages-2026-12-05

Source: the nightly package-update routine (`routines/package-updates.md`).

Scope: `@softure-ai/skills` 0.43.0 -> 0.44.0 (`package.json`, lockfile, the doctor pin in `.github/workflows/ci.yml`,
the managed block in `AGENTS.md`, a regenerated `context/state.json`).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a dependency bump; the package diff against 0.43.0, the installer output, the regenerated state
  and the doctor and audit runs are the research (plan.md).
