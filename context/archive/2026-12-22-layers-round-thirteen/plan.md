# Plan: layers-round-thirteen

Input: change.md. Complexity: small.

## Goal
1. A contract that both refs declare with the same `[MessageUrn]` is compared with itself.
2. The three texts and proofs say what the code knows.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The contract is compared with the one that had its URN and with itself, and is neither removed nor added.
- The deploy is looked up only for keys without a default, so the message says nothing about others; the class is unchanged.
- The method of a hey-api client stays unread; the README says that it counts with every method.

## Progress
- [x] The three fixes, each with a test that fails without it
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
