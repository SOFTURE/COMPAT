# Implementation review: release-gates-only-when-pending

Verdict: approved.

- The publish jobs are unchanged. All ten steps after the lookup carry the condition.
- A new step added without the condition fails the test; it would only run more, never less.
- README and the workflow header say what a run without a release does.
