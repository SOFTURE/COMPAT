# Plan review: cache-ref-tree-reads

Verdict: approved.

- Fixes the measured cause (repeated `git cat-file` spawns) instead of raising a timeout or splitting the case.
- Safe: a tree is bound to one resolved commit, so a cached read cannot go stale.
- The new test proves the behaviour without a spy: git is made unusable after the first read.
