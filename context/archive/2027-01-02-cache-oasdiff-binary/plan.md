# Plan: cache-oasdiff-binary

Input: change.md, research.md. Complexity: small.

## Goal
A gates job with a warm cache does not compile oasdiff; a miss behaves as before; a release never reads the cache.

## Approach
Turn on the cache of `setup-go` with the version file as its key. Rejected: `actions/cache` on the binary alone, which
adds one more third-party action to pin for a few seconds.

## Risks and rollback
- A stale version: a test ties the version in `ci.yml` to the pinned one, and the key to that file.
- A tampered cache: only code already on `master` writes the shared one, and `release.yml` keeps `cache: false`.
- Rollback: `cache: false`.

## Progress

### Phase 1: Cache and tests

#### Automated
- [x] 1.1 Cache on in `ci.yml`, off in `release.yml`, both asserted
- [x] 1.2 Gates green (typecheck, lint, test, build, test:pack)
- [x] 1.3 A second run on the pull request restores the cache: step times recorded — 6a1a6e1
