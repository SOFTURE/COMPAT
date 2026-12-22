# Implementation review: message-contracts-type-names

Verdict: approved.

- An enum that moves to another namespace while a second one of its name stays gives no finding on the properties that use it.
- A type that is read while its own base type is still open is not kept half read.
