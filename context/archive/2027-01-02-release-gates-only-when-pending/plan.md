# Plan: release-gates-only-when-pending

Input: change.md, research.md. Complexity: small.

## Goal
A run with nothing to release ends after the lookup; a run with a pending release does exactly what it did before.

## Approach
The same `if` on every step after the lookup. Rejected: a separate lookup job, which needs the publish jobs rewired to
other outputs and adds a job to every release.

## Risks and rollback
- A publish without gates: the steps and the publish jobs read the same output, and a test asserts it. Rollback: revert.

## Decisions (auto)
- The pending path itself is not run: it would need a release, which #252 excludes. Its steps and order are asserted
  by a test, and the commands are unchanged.

## Progress

### Phase 1: Condition and tests

#### Automated
- [x] 1.1 Every step after the lookup carries the condition; gate order asserted
- [x] 1.2 The lookup script answers `true` when npm or GitHub does not answer
- [x] 1.3 Gates green (typecheck, lint, test, build, test:pack)
