---
status: archived
roadmap_item: null
---

# Change: client-usage-type-arguments

Source: issue #178 (review loop). Important (round 7): the comma in `api.get<unknown, Pet[]>(url)` ended an arrow function for the reader, so the operation lost its function and always counted as called, and an unused operation kept its `breaking` class.

Scope: `src/layers/client-usage/declarations.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool; swagger-typescript-api writes every request like this.
