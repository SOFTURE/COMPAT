---
status: archived
roadmap_item: null
---

# Change: tokenizer-division-after-operand

Source: issue #178 (review loop). Minor (round 15): the `/` in `${total! / 20}` or `${index++ / 2}` read as the start of a regular expression, so the code behind it lost its functions, its methods or a request.

Scope: `src/layers/persisted-enums/tokenize.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: found with the differential run of the client reader; inside a template hole it came with the last commits, outside one it was older.
