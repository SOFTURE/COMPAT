# Plan: review-round-18-minors

Input: change.md. Complexity: small.

## Goal
1. Every written way to the module of a client is followed like an import of the object.
2. The search for one more object does not read the sources again.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The call that loads the module and the name of `import * as` are followed by the same reader as the object, with the way from the module to it.
- The whole module handed on hands on its objects, for named exports too.
- An import that leads to no file that was read counts for a package of the repository when the client lies in its folder, otherwise by the name of the file as before.
- Line endings are ignored only when texts are compared; statements keep their text.

## Progress
- [x] Module loads, whole modules and packages; places of each word kept per scan
- [x] Comparison of migrations without line endings
- [x] The test that keeps a temporary folder removes it
- [x] Tests: 12 fail without the fix; the others pin the forms that only read a member by its name
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
