---
change_id: ci-usage-report
title: "CI usage is measured weekly, reported, and flagged above a threshold"
status: archived
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
roadmap_item: null
---

# Change: ci-usage-report

Source: cockpit issue #249.

## Intent
The owner sees what CI costs per workflow and job every week and on demand, is told when it crosses a threshold, and
has a queued roadmap of savings to start later.

## Constraints
- Measurement, its workflow and the queued roadmap only: no existing workflow changes, no roadmap item starts.
- Only this repository is measured. No release, no deploy.
- This repository is public: no names or figures of other projects.

## Notes
- frame skipped: the issue states the problem and the scope.
- The measured report is in `research.md`; the savings are in `context/foundation/roadmaps/roadmap-ci-usage.md`.
