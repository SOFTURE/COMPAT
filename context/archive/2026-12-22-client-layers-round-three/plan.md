# Plan: client-layers-round-three

Input: change.md. Complexity: small.

## Goal
1. A required key that the compose service set at the base and no longer sets is reported.
2. An `environment` with an anchor, an alias or merge keys is read like a plain one.
3. A client function reached by a string (`api["createPet"]`) or after a `//` or `image/*` of JSX counts as referenced.
4. The call-site proof stops on `Object.assign(body, ...)` and on a default-exported wrapper that another file imports under another name.
5. Deleting a project gives no upgrade or downgrade.
6. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The lost deploy value uses the existing id `config-key-default-removed`, so `presence` and `accept` work as before; its message says that the deploy set the value.
- The service reader uses the entries of the pass-through reader, which already follows aliases; a whole service merged with `<<`, `extends` and `env_file` stay unread (README).
- Any string that is a name counts only in a file that calls a computed member (`api[name](body)`); a list of names elsewhere does not.
- The deletion rule asks for files that are gone from the revision: a project that takes over the version of another one is still an upgrade.
- In a workspace with one shared lockfile a deleted project can still read as an upgrade, since the lockfile itself changed.

## Progress
- [x] Code changes
- [x] Tests: 25, of which 15 fail without the fix and 10 guard against new false alarms
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
