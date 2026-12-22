# Plan review: sql-reader-gaps-round-five

Verdict: approved.

- A guard that looks in another table, or holds an `OR`, keeps `row-added-skipped`.
