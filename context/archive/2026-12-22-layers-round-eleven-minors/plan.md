# Plan: layers-round-eleven-minors

Input: change.md. Complexity: small.

## Goal
1. Names and members of a message are what the compiler makes of them, or the name stays open.
2. An accept entry for a conditional version covers the values that were reviewed.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A `global using` reaches the files below the same nearest `.csproj`; one in a file outside every project reaches all, since any project may link it. The finder of projects was already there for the deploy order and moved to its own file.
- The usings of the file itself come before global ones.
- Each part of a partial type keeps the usings of its own file.
- An explicit member hides that of an interface unless the public computed member has the same type.
- A positional parameter has no member of its own when a base record declares one of the name that is not abstract, as in C#; the wire name of the base counts. Six cases of an older test said otherwise and now use an abstract member.
- An accept entry names the values of a conditional version (`9.0.0`), not the property that holds them; such an entry with the property is reported as stale.
- Several `<Version>` children of one reference count like several conditional items.

## Progress
- [x] The fixes in both layers
- [x] Tests: 14 fail without the fix; the others pin what is still reported
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
