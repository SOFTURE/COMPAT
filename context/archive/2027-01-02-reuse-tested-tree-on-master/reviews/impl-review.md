# Implementation review: reuse-tested-tree-on-master

Verdict: approved.

- `!cancelled()` lets the gates run after a skipped (pull request, manual run) or failed lookup.
- The job token is read-only, is not kept in the checkout, and no `${{ }}` reaches a script body.
- The first merges after this one show both paths on `master`; the result goes on #252.
