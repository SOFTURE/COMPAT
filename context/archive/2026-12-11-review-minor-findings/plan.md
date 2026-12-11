# Plan: review-minor-findings

Input: change.md. Complexity: small (workflow pins, docs, mechanical export cleanup).

## Goal
1. No `uses:` of a third-party action without a 40-character SHA; the publish job installs a fixed npm version;
2. the `release.yml` header describes only what the jobs do;
3. `action.yml` input `github-token` and the README say the token reaches the config's commands;
4. `knip --include exports,types` reports nothing (entries: `src/cli.ts` and the tests);
5. every gate passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- SHAs are the commits the current major tags point to (checkout v4.4.0, setup-node v4.4.0, setup-go v5.6.0,
  upload-artifact v4.6.2, download-artifact v4.3.0), so behaviour does not change.
- npm 11.21.3 (newest 11.x): trusted publishing needs 11.5.1+; a major jump to 12 is not needed for this fix.
- Token: documented rather than scoped. Stripping it from the consumer's commands could break setups that need it
  (private registries); the consumer controls the job's permissions.
- Exports: the 11 never-used types are deleted; 137 symbols used only in their own module lose `export`. Exports that
  only tests import stay exported.
- Large modules stay whole: each is one cohesive scanner or rule table with its own tests; splitting carries risk with
  no behaviour gain. Recorded in AGENTS.md under `## Accepted trade-offs`.

## Progress
- [x] Action SHA pins in ci.yml, release.yml, action.yml; npm pin; release.yml header
- [x] Token note in action.yml and README (`test/readme.test.ts` passes)
- [x] Exports: 11 types deleted, 137 un-exported; knip clean; `tsc --noUnusedLocals --noUnusedParameters` clean
- [x] AGENTS.md accepted trade-off for the large modules
- [x] Gates: typecheck, lint, test, build, test:pack; doctor OK; language scan of the diff (no hits)
