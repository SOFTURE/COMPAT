---
status: archived
roadmap_item: null
---

# Change: client-usage-own-mutations

Source: issue #178 (review loop). Important (round 8): a hook that sends a body through its own mutation (`const saveDraft = () => mutation.mutate({ status: "draft" })`) was left out of the proof, so a new required property that only the pages send turned `safe`.

Scope: `src/layers/client-usage` (the new `own-mutations.ts`, `find-sent-literals.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff: the gate passed with exit code 0.
