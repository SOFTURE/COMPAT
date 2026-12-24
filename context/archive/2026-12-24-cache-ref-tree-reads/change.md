---
status: archived
roadmap_item: null
---

# Change: cache-ref-tree-reads

Source: issue #229 (a case of `test/layers/sql-migrations/moved-migrations.test.ts` runs past its 60 s timeout on a
4-core machine) and the owner's word in the project chat (2026-12-24): verify the open issues, fix them, release.

Scope: why the case is slow and the fix of that cause; a test that fails without the fix.
Out of scope: the package version and releasing (its own change), splitting or loosening the test.

## Notes
- frame skipped: the issue names the symptom; research measured the cause.

## Roadmap handoff
- Status: done
- Done: #229, each file of a ref read from git once (the slow sql-migrations case 42 s -> 4 s)
