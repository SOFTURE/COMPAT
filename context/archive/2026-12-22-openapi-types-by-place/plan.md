# Plan: openapi-types-by-place

Input: change.md. Complexity: small.

## Goal
1. A break of the written specs is left out only when every schema of that request or response was read and compared with its type.
2. A nullable reference is the type behind it, in the notation of every generator; a changed type and a new required property behind it are breaks, a value that may now be null in a request is none.
3. The types of two unions are matched by the place that uses them and their key, so a DTO that is split in two is no break.
4. A type that refers to a part of itself does not fail the API, and an optional property that moved to the base class shows its new type.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One change instead of three: the findings share their cause, and the resolved specs replace the search for renamed types, the comparison with merged `allOf` and the list of changes that put it in doubt.
- The tool merges `allOf` itself, because oasdiff drops `nullable` beside it and makes closed classes empty.
- A YAML spec is read through `oasdiff upgrade`, so it is compared like a JSON spec; what it says about null beside a reference is taken from the written specs, since the conversion drops it.
- What cannot be resolved (two unions in one `allOf`, contradicting parts, references to other files) stays as written and its breaks stay `breaking`.
- When the second comparison fails, the findings are those of the written specs and a note says why.

## Progress
- [x] Reader, pairing, comparison; two modules and the third oasdiff run removed
- [x] README
- [x] Tests with the real oasdiff: 27 on changed types and 1 for a failing second run, of which 23 fail without the fix; two older tests follow the more exact change id and the types now listed as `safe`; the 5 unit tests of the removed rename search are gone, its cases are in the end-to-end tests
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
