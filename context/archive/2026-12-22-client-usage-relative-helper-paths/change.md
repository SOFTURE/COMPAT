---
status: archived
roadmap_item: null
---

# Change: client-usage-relative-helper-paths

Source: issue #178 (review loop). Minor (round 14): a relative path that a helper of the client gets (`send("api/pets")`) was read as no call, so a removed operation called that way turned `safe`.

Scope: `src/layers/client-usage/read-typescript-client.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the change before this one covered a single word and named this form as left.
