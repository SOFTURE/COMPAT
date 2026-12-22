# Plan: client-usage-unread-paths

Input: change.md. Complexity: small.

## Goal
1. Every string that starts with `/` is a path, in whatever characters, also behind a host, a base URL hole or inside a template hole.
2. A URL string of a request that is no such path fails the layer.
3. No unread URL and no lost operation in the output of the generators the README names.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A deny list replaces the list of allowed characters: a string that is no path only adds an operation nobody asks about.
- `axios.get("api/pets")` is reported as unread, as `url: "api/pets"` already was.
- A media type, a text with blanks and the `*/api/pets` of a generated mock handler are no request URLs, and the default of a base URL is no operation.
- A path inside a hole behind a path (`/api/pets${id ? `/${id}` : ""}`) adds the longer path.

## Progress
- [x] Path literals, paths in holes and operands, unread request strings
- [x] Tests: 19 fail without the fix; the others guard against new false alarms
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
