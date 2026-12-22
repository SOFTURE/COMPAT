# Plan: client-usage-possible-paths

Input: change.md. Complexity: small.

## Goal
1. What a request plainly shows as a path is read, and only that proves anything.
2. What it does not plainly show never reads as "not called" and never fails the layer while the file shows path text for it.
3. The layer fails only for a request that shows no path at all.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The evaluator of arrays, `concat` and conditions is gone. A request reaches path texts, in it and through the names in it; each with the rest of the expression behind it is an operation marked `isPossible`, which keeps a class and proves nothing.
- Names lead to the values of the function around them first, then to any in the file; a base that nobody names (`super("/api/pets")`, a `baseURL`) stands for the paths that no request with a known method makes.
- A possible operation knows its method and its function, so `sources` tell whether it is called.
- A possible operation counts in the rollback view too: such a request no longer fails the layer, so leaving it out would hide it.
- The text from the first `?` on is no path.

## Progress
- [x] `possible-paths.ts`, its use in `readOperations`; `built-paths.ts`, `separators.ts`, `possibleCalls` and `isPathCovered` removed
- [x] Tests: 38 fail without the fix, among them 39 ways to write a request, each with a called and an uncalled operation
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
