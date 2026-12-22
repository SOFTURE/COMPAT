# Plan: client-usage-zod-optional-calls

Input: change.md. Complexity: small.

## Goal
1. A member that the schema lets a client leave out proves nothing.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `prefault` counts for `z.input` only: its output is what the schema in front of it gives.
- A member changed by `apply` is not followed, like one with `transform`.

## Progress
- [x] The three calls in the reader
- [x] Tests: 3 fail without the fix; one pins that the output of a prefault is still a proof
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
