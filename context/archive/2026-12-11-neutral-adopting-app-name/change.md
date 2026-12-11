---
status: archived
roadmap_item: null
---

# Change: neutral-adopting-app-name

Source: issue #156 (found by the quality and security review in #155, `master` at 3ba87b1).

Scope: replace the name of a private adopting app in every tracked file (README examples, tests, fixtures, fixture
file names, archived `context/` artifacts) with the neutral placeholder `Acme` (`ACME`, `acme`, keeping the case), and
add a test that keeps the name from coming back.
Out of scope: rewriting git history; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the issue names the finding; a case-insensitive `git grep` of the tracked files lists all 78 files
  and is the research (plan.md).
