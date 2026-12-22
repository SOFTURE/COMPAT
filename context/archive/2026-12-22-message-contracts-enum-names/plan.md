# Plan: message-contracts-enum-names

Input: change.md. Complexity: small.

## Goal
1. When a property names an enum at both refs, the members decide; every other change of the type stays `breaking`.
2. A lost member is one finding, and a URN without the default prefix is another identity than the same text behind it.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Every pair of enums that a property connects is compared, also when the old enum is still declared, so an enum split off for one message is compared too.
- Enums of sources with another `enumStorage` stay a changed type, since the wire writes them in another way.
- Two existing tests expected a changed type for one enum in place of another with the same member; they now expect no finding, or the renamed member.
- Findings with the same id, class, scope, subject and message are one; the first evidence stays.

## Progress
- [x] Pairs of enum names, comparison with every one of them, one finding per change, the prefix of the URN
- [x] Tests: 27 fail without the fix, 19 of them existing tests with a new expectation
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
