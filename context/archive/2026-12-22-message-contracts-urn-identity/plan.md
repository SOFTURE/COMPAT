# Plan: message-contracts-urn-identity

Input: change.md. Complexity: small.

## Goal
1. A message is identified by its URN, written or derived.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The identity is `Namespace:Outer+Inner`; a leading `urn:message:` is dropped with either value of `useDefaultPrefix`.
- `Acme.Orders.Placed` in the attribute stays another URN.
- A generic type has no default a plain name could write, so its attribute never matches.
- Only the RabbitMQ form of the default exchange (`Acme.Orders:Outer-Inner`) is known; any other name stays a change.
- A contract may stand next to the old one whose URN it takes; two equal attributes still fail.

## Progress
- [x] Identity in URN form, reader of the attribute's arguments, default exchange name
- [x] Tests for moved, nested, generic and coexisting types; 2 existing tests look types up by the new key
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
