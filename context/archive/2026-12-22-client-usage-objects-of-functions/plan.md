# Plan: client-usage-objects-of-functions

Input: change.md. Complexity: small.

## Goal
1. A function that an object with a name holds under its own name counts as called only when the sources or the client name it.
2. An object that some code hands on keeps every function in it counted as called.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An object counts when it is the value of a top-level variable or a class field, the default export or the result of a named function, also nested in such an object; an argument, a list, another key and a local variable of a function stay a use.
- The names of the object are followed through the client and the sources: variables, patterns, imports, exports and the default export. Reading a member by its name is the only use that is allowed; every other one, or one the reader does not know, hands the object on.
- A name is followed in every file where it may mean the object, so a namesake can keep a class but never lower one.

## Progress
- [x] Reader of the objects and of what the code does with them
- [x] Tests: 25 fail without the fix; the others pin 39 ways to hand an object on or to use the functions otherwise
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
