# Plan: client-usage-names-in-text

Input: change.md. Complexity: small.

## Goal
1. A request is called unused only when no source writes the name of its function, in code, in a string that may reach it, or in the code of a template attribute.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Strings count in every source as soon as one source reads a member that may be a client function by a key, or hands the module or an object of the client on whole; without such code a string stays text, so a label or an event called like a request does not matter.
- What is read by a key is followed to where it comes from: an object or an array written out in the sources, the platform and installed packages hold no client function; a module nobody read may.
- The proof of a sent body stops at such a string too, for the client function and for a wrapper of a module that is read by a key.
- In a file that is no script only attributes that hold code count (`@`, `:`, `v-`, `(...)`, `[...]`, `*`, `on...`); `name="listPets"` is text. The state of a mutation in an attribute (`save.isPending`) keeps the proof.

## Progress
- [x] Reader of members read by a key and of names in strings; template attributes read as code
- [x] Tests: 26 fail without the fix; the others pin the strings and attributes that still count as text
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
