# Plan: message-contracts-transitive-bases

Input: change.md. Complexity: small.

## Goal
1. A base type counts as removed only when the message no longer derives from it on any way through the sources.
2. A renamed type parameter changes no property, and a C# name may hold every letter the tokenizer reads.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Each type gets the base types it reaches through declared types, with type arguments filled in and declared types under their full names, so another interface of the same simple name does not stand in for the lost one.
- A loss further up is still reported once, on the type whose base list changed.
- The type parameters of the revision are read under the names the base gives them at the same place; two that swap places are a change.
- One pattern for C# names serves the parser's safety net, the type normalizer and the broker calls.

## Progress
- [x] Base types reached through the sources; type parameters by place; one pattern for names
- [x] Tests: 16 fail without the fix; the others pin the base types that are still reported as removed
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
