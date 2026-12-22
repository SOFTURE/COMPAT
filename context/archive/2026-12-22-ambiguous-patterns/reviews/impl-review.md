# Implementation review: ambiguous-patterns

Verdict: approved.

- The analyser finds no exponential pattern in `src/` any more; it could not finish 11 patterns within its time limit, which hold the same name pattern and were tried on long input instead.
