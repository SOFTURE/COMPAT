# Plan review: sql-objects-new-in-the-release

Verdict: approved.

- A plain `CREATE` only succeeds when no such object exists, so no old build can use it.
- Without a base migration the drop still counts as unproven (tested).
