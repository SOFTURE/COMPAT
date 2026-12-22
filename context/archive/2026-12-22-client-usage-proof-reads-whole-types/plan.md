# Plan: client-usage-proof-reads-whole-types

Input: change.md. Complexity: small.

## Goal
1. A type, alias, schema or binding proves a value only when the reader reads all of it.
2. Two variables that lead to each other end the proof instead of overflowing the stack.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An allow-list of type forms (name, array, tuple, object, literal, intersection) replaces the list of names found in a type; everything else is unread.
- An object alias counts only when it ends at its closing brace; a schema name with any second variable of that name is ambiguous.
- A `const` body that is rebound, written to or has a member deleted, and a hook result used other than through a member, stop the proof.

## Progress
- [x] Type reader, schema reader, bindings and hook results
- [x] Tests: 25 new cases; 13 fail without the fix, the others pin what is and is not proved
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
