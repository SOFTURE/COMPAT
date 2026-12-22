# Plan: client-layers-false-alarms-round-two

Input: change.md. Complexity: small.

## Goal
1. An array literal and a comparison with a number are no branch on an enum; nested type arguments (`>>`) and options of a call are read correctly in a generated client.
2. A `returnedBy` API that no client targets keeps its findings, with a note; a path parameter is never dropped to find a match.
3. The types of the sources are read once per client ref; the compose patterns are linear for every character.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An unknown API is indistinguishable from a typo, so it proves nothing; the README sentence changes.
- The README names the uses of an enum property that are not branches.

## Progress
- [x] Readers, scope, patterns, cache
- [x] Tests: 9 behaviour tests and 2 large inputs; 8 fail without the fix, and one large input does not finish in 45 s without it
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
