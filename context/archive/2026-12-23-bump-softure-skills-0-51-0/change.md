---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-51-0

Source: cockpit issue #224 (bump `@softure-ai/skills` to 0.51.0 in its own pull request, merge on green CI).

Scope: `@softure-ai/skills` ^0.50.1 -> ^0.51.0 (devDependency, lockfile), its pinned versions in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, the managed block of `AGENTS.md`, and `context/state.json` when
`softure-skills state` changes it.
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; the steps are named in the issue (plan.md).
