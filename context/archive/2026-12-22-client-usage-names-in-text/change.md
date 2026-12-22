---
status: archived
roadmap_item: null
---

# Change: client-usage-names-in-text

Source: issue #178 (review loop). Important (round 8): a client function that the sources only name in a string (`useApi("listPets")`, where another file calls `api[name]()`) or in an attribute of a template (`@submit="save"`) was read as unused, so the removal of its operation, or a new required property of its body, turned `safe`.

Scope: `src/layers/client-usage` (the new `text-names.ts`, `module-names.ts`, `find-sent-literals.ts`, `read-typescript-client.ts`, `refine.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the command line tool and the real oasdiff: the gate passed with exit code 0.
