# Plan: client-usage-own-mutations

Input: change.md. Complexity: small.

## Goal
1. A body sent through a hook is proven only when every call of `mutate` is read, those inside the hook included.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The mutation is followed from the call that takes `mutationFn`: returned directly, held by a variable, or taken apart by a pattern with or without a rest.
- An allow-list of uses: a call of `mutate`, a read of another member, a dependency list, and the result of the hook, also through a variable or `useMemo`. Anything else (passed on, kept in a reference, wrapped by a call, `mutate` under another name) proves nothing.

## Progress
- [x] Reader of the calls a hook makes of its own mutation
- [x] Tests: 19 fail without the fix; the others pin the hooks whose callers are still proven
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
