# Plan: client-usage-changed-bodies

Input: change.md. Complexity: small.

## Goal
1. Every use of a body in its scope is a read the reader knows, or the proof stops and names the place.
2. A value written anywhere in its file, or declared in a form the reader does not read, proves nothing.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An allow-list of uses (the call itself, member reads, a shallow copy, tests, `console.*`, `JSON.stringify`) replaces the list of known writes.
- A `const` body is looked up in its own block, so another object of that name elsewhere in the file does not matter.
- `a as T || b` is no longer read as `a`.
- The constructor parameter with a modifier, a minor finding of the same round, is part of this rule and fixed here.

## Progress
- [x] Uses of a name, scopes of a body, parameters with modifiers
- [x] Tests: 31 fail without the fix; the others pin what is still proved
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
