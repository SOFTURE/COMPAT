# Implementation review: bump-softure-skills-0-51-1

Verdict: approved.

- Diff: `package.json`, `package-lock.json`, the version and checkout pins in the two workflows and this archive
  folder. No source or test file changed.
- `roadmap-sync` pushes with the credentials that `actions/checkout` persists; its first run on v7.0.1 is the one on
  the merge commit, so that run is read after the merge.
- Not touched, as scoped: the v4.4.0 checkout pins in the other `ci.yml` jobs and in `release.yml`.
