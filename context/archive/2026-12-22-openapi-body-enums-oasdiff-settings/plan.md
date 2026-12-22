# Plan: openapi-body-enums-oasdiff-settings

Input: change.md. Complexity: small.

## Goal
1. oasdiff decides about a new value of a body enum as it does for a property: filters, ignore files, severity levels, stability levels and prefixes count.
2. No name that only the compared documents have reaches a report.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The aligned documents repeat the values of a body enum as a property `whole-body` of that body, in place of the own comparison; the change gets its id and text back, and every other change about that property is dropped.
- No extra media type or status: oasdiff pairs and renames those, so one of our own could change other findings.
- The name is fixed, because a line of an `--err-ignore` file has to say it; it only gets longer when a spec uses the same word.

## Progress
- [x] Values of a body enum repeated in the aligned documents, own comparison removed
- [x] Tests: 5 fail without the fix; the others pin that no such name is shown and that a real property with it is kept
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
