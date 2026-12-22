# Plan: client-usage-hook-bodies

Input: change.md. Complexity: small.

## Goal
1. A client function that another function of the generated client calls is proven from its call sites only when the sources use none of those functions.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The functions around the call are followed through each other to the outermost one, so a chain of generated helpers reads as the hook the sources call.
- A `typeof createPet` in a type and a member under its own name (`return { createPet }`) are no calls: the sources still name the function.
- A use outside every function, such as an alias, always stops the proof.

## Progress
- [x] Reader of the wrapping functions and the check before the call-site proof
- [x] Tests: 7, of which 5 fail without the fix and 2 guard against new false alarms
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
