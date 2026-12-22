# Plan: client-usage-values-up-to-their-end

Input: change.md. Complexity: small.

## Goal
1. A type alias, a schema, an object literal and an expression are read up to their end, or prove nothing.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One function finds the end of an expression, with the line rules of JavaScript; the copy of the call reader, which looked for a `;` only, is gone.
- `z.infer<typeof s> & { ... }` still counts: members can only be added or narrowed there.
- `z.object({ ... }) satisfies T` keeps its members, `as T` does not.
- The same check for literal objects behind `typeof X[keyof typeof X]` and for objects that write out all they hold.

## Progress
- [x] Shared end of expressions and aliases, used by the zod, alias and call readers
- [x] Table-driven tests: 21 fail without the fix, among them 5 values without semicolons that were not proven although they are always sent
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
