# Plan review: client-usage-own-mutations

Verdict: approved.

- Hooks that return the mutation, spread it into their result or memoize that result keep the proof, so ordinary hooks give no false alarm.
