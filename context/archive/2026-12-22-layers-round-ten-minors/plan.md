# Plan: layers-round-ten-minors

Input: change.md. Complexity: small.

## Goal
1. A finding names a change that reaches a consumer or a package that went down.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A short list of interfaces of .NET is no base type of a message; one of that name that the sources declare still is.
- A project file or a `package.json` that the base does not have is new. Its version counts when a project of the base declares the package no more, since the new one may be that project after a move.
- A new `Directory.Packages.props` is no new project: it sets the versions of projects that were there.

## Progress
- [x] The two comparisons
- [x] Tests: 4 fail without the fix; the others pin the downgrades and base types that are still reported
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
