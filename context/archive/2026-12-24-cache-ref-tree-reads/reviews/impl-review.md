# Implementation review: cache-ref-tree-reads

Verdict: approved.

- Diff: `readFile` in `src/git/ref-tree.ts` returns a promise cached per path; the git read moved unchanged into
  `readBlob`. One new test; this archive folder.
- Callers that read a file the tree does not have still get `null` (the listing check runs inside the cached read).
- No caller mutates the returned string, and strings are immutable, so sharing a result is safe.
- #229 case 42 s -> 4.1 s on 4 cores; full suite green.
