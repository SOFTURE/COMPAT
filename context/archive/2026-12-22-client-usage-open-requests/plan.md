# Plan: client-usage-open-requests

Input: change.md. Complexity: small.

## Goal
1. A request that takes its path from elsewhere never makes an operation read as "not called" while the file holds a text for it.
2. No uncalled operation of a generated client loses its refinement.
3. The net proves nothing and fails no layer.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One net in place of one rule per form: a file with an open request may call every text in it that can be a path or the end of one.
- The method of the open request and what it puts behind the text narrow the net: `${this.path}/${id}` of a `get` gives `GET .../pets/{}` only.
- A function that gets its path opens the file only when a caller in it shows no path, so an ordinary fetch wrapper opens nothing.
- Left out are keys, modules, types, compared texts, names of stored values, and lists of tags and cache keys.
- A path named by an import of another file may be any path with that method.
- The rules for bases that nobody names (`super("/api/pets")`, a `baseURL`) are gone; the net covers them.

## Progress
- [x] The net in `addPossibleOperations` and `findPathTexts`
- [x] Tests: 20 fail without the fix, among them 15 ways to get a path from elsewhere; the others pin what the net leaves out
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
