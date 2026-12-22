# Plan: layers-hidden-changes-round-eight

Input: change.md. Complexity: small.

## Goal
1. A glob of `returnedBy` matches every path of a client that may be the operation, with or without the prefix of the spec.
2. A compose entry sets an appsettings key only as .NET reads it, as in the `outbound` layer.
3. An upgrade or a downgrade of one project is reported whatever the other projects declare.
4. A target or a code in a comment is neither called nor translated.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The prefix of a glob may be left out past a wildcard, a parameter and an alternation; what is left has to name something. A glob that names nothing but the prefix (`/api/**`) needs the prefix in the client path, or it would match every call; the README says so.
- `/api/carts/**` includes `/api/carts`.
- Versions are compared over all projects first, then project by project. A lockfile of a workspace gives each app its own versions.
- Installed copies of a watched transitive package stay one set of versions: which package gets which copy may change with an install.
- Comments are blanked with the scanner of C#, TypeScript and JavaScript that exists; `///` comments, other files and files the scanner may have misread stay as they are.

## Progress
- [x] The four readers
- [x] Tests: 24 fail without the fix; the others pin the paths, keys and comments that must not match
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
