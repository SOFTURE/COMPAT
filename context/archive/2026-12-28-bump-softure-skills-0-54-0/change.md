---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-54-0

Source: cockpit issue #239 (bump `@softure-ai/skills` to 0.54.0, re-run the installer, keep `context/state.json` out
of the pull request, `doctor` exits 0, merge on green CI).

Scope: `@softure-ai/skills` ^0.53.0 -> ^0.54.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and the managed block in `AGENTS.md`.
Out of scope: `context/state.json` (`cloudState: "action"`), releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- The bump and the installer were run before these artifacts were written; the plan records the same steps.
