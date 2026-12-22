# Plan: message-contracts-using-aliases

Input: change.md. Complexity: small.

## Goal
1. An alias reads as the type it stands for, in a property, a base type and a type argument.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An alias of a type outside the sources is replaced by its target (`Guid` for `using OrderId = System.Guid;`), so introducing it is no change and pointing it elsewhere is one.
- Aliases of generic types, tuples and arrays (C# 12) are read too: the reader of property types reads their targets without new code.
- Names inside a target are looked up from the scope of the directive, since no other `using` of the file reaches them.
- An added property is optional when the target of its alias is nullable.

## Progress
- [x] Aliases resolved before the search by simple name, targets read as types
- [x] Tests: 185 fail without the fix, a table of alias kind, place of use and place of the directive; the others pin scopes and generic names
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
