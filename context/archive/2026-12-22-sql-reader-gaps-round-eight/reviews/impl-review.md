# Implementation review: sql-reader-gaps-round-eight

Verdict: approved.

- The routine code is a file of its own, `helper-routines.ts`.
- The size of the `MERGE` test makes the old reader run past the test timeout; no test measures time.
