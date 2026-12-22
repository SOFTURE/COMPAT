# Plan: client-usage-built-paths

Input: change.md. Complexity: small.

## Goal
1. Every one of these forms is read as a path or fails the layer; none reads as "not called".
2. Ordinary clean-ups of slashes in a `url` or `path` variable do not fail the layer.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A small evaluator gives the texts an expression may have: arrays, `concat`, `join`, templates, conditions, constants of the file. A text that is no path adds an operation nobody asks about.
- What it cannot tell (an array changed by `push`, more than 64 values, an imported constant joined to the base) fails the layer.
- A path the reader already had is not added again, so the proof of a request body stays.
- A pattern counts as one for slashes when it holds a slash and otherwise only signs; one that may match nothing (`/^\/?/`) needs callers whose paths were read.
- The tokenizer keeps the pattern behind the token in front of it, and skips patterns in template holes.

## Progress
- [x] `built-paths.ts` and its use in `readOperations`, patterns in the tokenizer, `replace` in `separators.ts`
- [x] Tests: 42 fail without the fix; the others pin what is no path and no failure
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
