---
status: archived
roadmap_item: null
---

# Change: client-usage-functions-without-semicolons

Source: issue #178 (review loop). Important (round 12): in code without semicolons a call in a ternary (`ok ? format(v) : v.name`) read as a function that holds the code behind it, so a value that is always sent kept its `breaking` finding.

Scope: `src/layers/client-usage/find-sent-literals.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one.
