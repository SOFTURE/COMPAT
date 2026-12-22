# Plan: message-contracts-type-names

Input: change.md. Complexity: small.

## Goal
1. A type name means the type that the compiler finds, for base types and for the types of properties.
2. A name that stays open gives neither a false `breaking` nor a silent pass.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Names are looked up from the enclosing types and namespaces outwards, at each namespace first its own types, then its `using` directives, with aliases and `global using`.
- Property types and base types are compared by the full names found; a type that only moved to another namespace is reported once, as the move.
- Two names of which one only leaves out the namespace are the same, so a type outside the sources that is written out in full is no change.
- A name that no `using` of the sources settles gets a note with its meanings. The other ref decides when it tells the base type; else a member that only such a base type may still have is `needs-action`.
- `using static`, `<Using>` of a project file and nested types that a base class gives are not read.

## Progress
- [x] Resolver of type names; `using` directives read with their namespace
- [x] Tests: 11 fail without the fix; the others pin the names that still count as another type
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
