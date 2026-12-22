---
status: archived
roadmap_item: null
---

# Change: client-usage-built-paths

Source: issue #178 (review loop). Important (round 14): a request path that the client puts together (`fetch([BASE, "api", "pets"].join("/"))`, `concat`, `new URL("pets", BASE)`, `urlJoin(BASE, "pets")`) was not seen, so a removed operation that it calls turned `safe`.

Scope: `src/layers/client-usage` (the new `built-paths.ts`, `read-typescript-client.ts`, `separators.ts`, `paths.ts`), `src/layers/persisted-enums/tokenize.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a table of 60 ways to write a path showed 40 that gave neither an operation nor an unread URL. A `/` put in by a pattern (`url.replace(/\/+/g, "/")`) failed the layer, and a pattern with a slash in a template hole swallowed the code behind it.
