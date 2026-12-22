# Plan review: sql-guarded-explicit-ids

Verdict: approved.

- The checks are kept per table with a set of ids, so thousands of guarded inserts stay linear.
