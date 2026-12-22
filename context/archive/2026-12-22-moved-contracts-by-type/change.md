---
status: archived
roadmap_item: null
---

# Change: moved-contracts-by-type

Source: issue #178 (review loop). Important (round 19): with the folder of a contracts source moved, files were paired by name and whole folders taken with them. Equal copies of a message that a release merged into one project failed the layer (declared more than once), and a `global using` alias in a file that did not pair made every use of it a changed type (`breaking`), on moves that change no contract.

Scope: `src/layers/message-contracts` (`moved-contracts.ts`, the new `scan-contracts.ts`, the layer), `src/layers/moved-files.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the built command line tool; the round before passed them.
