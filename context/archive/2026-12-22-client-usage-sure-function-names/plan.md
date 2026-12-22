# Plan: client-usage-sure-function-names

Input: change.md. Complexity: small.

## Goal
1. A request has a function name only when every caller of the function has to write that name; in every other case it counts as called.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Sure names are functions and variables declared in statements, methods and fields of classes, and members of objects the client hands out; anything else belongs to the function around it.
- A member of an object also counts as called when the sources name every step to the object and read no other request of it by name: a library may call it by its own name, as with `useQuery(petQueries.list)`.
- A method named for the request counts only when it is the only one around it; otherwise the request counts with every method.
- A default export has no sure name, since another file may import it under any.

## Progress
- [x] Reader of declarations, objects handed on, the method of a request, the position of a body behind a destructured parameter
- [x] Tests: a table of 16 kinds of function by 13 places by 4 requests, and single cases; they fail without the fix where the old name was wrong
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
