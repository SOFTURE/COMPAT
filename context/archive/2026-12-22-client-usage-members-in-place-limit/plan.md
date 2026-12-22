# Plan: client-usage-members-in-place-limit

Input: change.md. Complexity: small.

## Goal
1. The README names the limit.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Not built, because it costs refinement on ordinary code: `vi.spyOn(petApi, "listPets")` in a test among the sources, `petApi` in the dependencies of an effect or the value of a context, and data in a variable or a property with the name of the object (`pets`) would each make every function of the client count as called.

## Progress
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
