# Plan: message-contracts-hidden-members

Input: change.md. Complexity: small.

## Goal
1. A member that a message or a base class of it declares hides the member of the same C# name in the types above it.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Members are matched by their C# name; the wire name still decides what is compared.
- Base classes are read before interfaces, whatever the order of partial declarations, because a base class implements the interfaces next to it.
- An explicit implementation hides only the member of an interface, and only in a class or a record.
- A computed member (`=>`) hides one above it only when an attribute renames or ignores it; a plain one keeps what the interface declares.
- An overridden member renamed on the wire counts as the renamed one only; whether System.Text.Json also writes the name of the base class was not run, so the reader takes the strict side.

## Progress
- [x] Reader of ignored, renamed and explicit members; inheritance by C# name
- [x] Tests: 94 fail without the fix; the others pin the members that stay on the wire
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
