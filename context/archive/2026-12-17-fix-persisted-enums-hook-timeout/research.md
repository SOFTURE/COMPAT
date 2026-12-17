# Research: fix-persisted-enums-hook-timeout

- `vitest.config.ts` sets `testTimeout: 60_000` but no `hookTimeout`, so every `beforeAll` keeps vitest's 10 s
  default while the tests it prepares get 60 s.
- The hook calls `createRepo` (`test/helpers/git-repo.ts`), which spawns one synchronous `git add` per file: the
  persisted-enums fixture has 11 files in its first commit plus the files of its second, so about 25 git children
  before `openRefTree` adds its own (`rev-parse` twice per tree). Under a loaded runner (one worker per file,
  116 files) each process start can take hundreds of milliseconds, which is enough to pass 10 s.
- No hang source found: `execFileSync` pipes stdin (git never waits on a terminal), commits are not signed, and
  `runProcess` in `openRefTree` has its own timeout. The cost is the number of children, not one stuck child.
- 45 test files use `createRepo`, so the fix in the helper speeds up all of them.
