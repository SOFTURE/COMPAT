# Plan: client-layers-round-seven-minors

Input: change.md. Complexity: small.

## Goal
1. `request<any>('delete', url)` gives its method, `["/pets", id].join("/")` its path, and a parameter named like its function is no use of the function.
2. A literal the client writes where the spec has a parameter counts as a call (`/settings/theme` for `/settings/{key}`).
3. `api.get("pets")` of an axios, ky or got client is reported as unread instead of being passed over.
4. Members inherited by an interface or a class are part of the body type.
5. `[JsonPropertyName(name: "n")]` is read, and the type arguments of a base class are filled into the properties it gives.
6. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A literal counts for a parameter only when the client never writes that path with its parameter, so a generated client with `/pets/search` and `/pets/{id}` keeps them apart.
- A one-segment path is told from the key of a map by the client it is called on.
- A name the sources build at runtime is not read; the README says so.

## Progress
- [x] Code changes
- [x] Tests: 11 fail without the fix; the others guard against new false alarms
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
