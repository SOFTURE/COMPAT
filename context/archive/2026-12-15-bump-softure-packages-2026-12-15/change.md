---
status: archived
roadmap_item: null
---

# Change: bump-softure-packages-2026-12-15

Source: the nightly package-update routine (`routines/package-updates.md`).

Scope: `@softure-ai/skills` 0.44.1 -> 0.45.2 (`package.json`, lockfile, the doctor pin in `.github/workflows/ci.yml`,
the managed block in `AGENTS.md` refreshed by the installer).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump with no breaking change; the package diff against 0.44.1, the installer output, the
  regenerated state and the doctor and audit runs are the research (plan.md).
