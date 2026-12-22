---
status: archived
roadmap_item: null
---

# Change: drop-and-truncate-lists

Source: issue #178 (review loop). Important (round 3): `DROP VIEW a, b` reported only `a`, so with `a` created again the dropped `b` passed the gate.

Scope: `src/layers/sql-migrations/rules.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the layer.
