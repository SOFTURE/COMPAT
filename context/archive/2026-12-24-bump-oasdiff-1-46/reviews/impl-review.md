# Implementation review: bump-oasdiff-1-46

Verdict: approved.

- Diff: the pin and its checksums, the warning list, the body-enum repeat and reader, the shared-schema name restore,
  README, the version in CI, release and tests, and this archive folder.
- Checksums: archives match `checksums.txt` of v1.46.0; binary hashes come from those archives, so the download test of
  a cached binary keeps verifying offline.
- A consumer's `--err-ignore` line for a body behind a reference keeps working (`whole-body` property unchanged).
- Full suite green with the real oasdiff 1.46 required; the CI `gates` job installs the same version.
