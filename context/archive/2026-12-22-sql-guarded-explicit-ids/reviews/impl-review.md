# Implementation review: sql-guarded-explicit-ids

Verdict: approved.

- `ON CONFLICT` inside a string value is not read as a guard (tested).
