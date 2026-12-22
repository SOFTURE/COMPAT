---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-50-1

Source: cockpit issue #221 (bump `@softure-ai/skills` to 0.50.1, including the 0.50.0 steps, merge on green CI).

Scope: `@softure-ai/skills` ^0.49.0 -> ^0.50.1 (devDependency, lockfile), its pinned versions in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, the managed block of `AGENTS.md`, and `context/state.json`
rewritten by `npx softure-skills state`.
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; the steps are named in the issue (plan.md).
