# Plan: client-usage-names-for-helpers

Input: change.md. Complexity: small.

## Goal
1. A one-word string given as the first argument to a function of the client that passes a parameter to a request keeps the class of a matching operation, whatever its method.
2. It never fails the layer, raises a class or proves anything.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- These calls stand in `possibleCalls`, apart from the operations, so a client with nothing else still reads as one without operations, and a separator is not cleared by them.
- They have no body and no function name: they count as called whatever the sources name.
- The rollback view leaves them out, since it raises classes; `returnedBy` of error-codes gets them, since a call keeps a finding there.

## Progress
- [x] `findPossibleCalls`, its use in `findCalls` and in the calls given to error-codes
- [x] Tests: 3 fail without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
