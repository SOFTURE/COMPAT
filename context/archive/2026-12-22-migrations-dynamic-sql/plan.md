# Plan: migrations-dynamic-sql

Input: change.md. Complexity: small.

## Goal
1. Literal dynamic SQL is matched like any other statement; a concatenation or `format(...)` is matched as far as its literals show it.
2. Dynamic SQL that shows no statement is reported as `unreadable-sql` (`needs-action`) instead of nothing.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- New rule id `unreadable-sql`, the counterpart of the seed layer's `unreadable-write`: a gate must say what it did not read.
- The `DROP CONSTRAINT` block that EF Core writes with a variable stays without a finding, like other dynamic statements no rule reports.
- The nesting limit goes from 3 to 20: nested text always shrinks, so the limit is only a stack guard.

## Progress
- [x] Shared reader, sketch of concatenated SQL, loop bodies, nesting limit
- [x] Tests: 14 cases plus 2 rule cases; 13 fail without the fix, the others pin what stays silent
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
