---
status: archived
roadmap_item: null
---

# Change: client-usage-sure-function-names

Source: issue #178 (review loop). Important (round 7): a request inside a method among the options of a hook (`async mutationFn() { ... }`), a typed variable or a named function expression got a function name no caller writes, so the called operation read as "not called" and its finding turned `safe`.

Scope: `src/layers/client-usage` (`declarations.ts`, `read-typescript-client.ts`, `refine.ts`, `client-usage-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool; a generator of client shapes found the typed variables, option objects and shared methods.
