# Core follow-ups

- [x] 2026-10-07 backward-compat-checker impl review (done in sql-migrations-layer): `RefTree.readFile` decodes UTF-8 only; detect UTF-16 (BOM) for SQL Server scripts before the sql-migrations layer parses them (warning) src/git/ref-tree.ts
- [ ] 2027-01-02 reuse-tested-tree-on-master: a merge that moves a roadmap row is followed by the roadmap-sync commit, whose CI is a manual run and tests in full (about 6 min), although it changes only `context/`; let the lookup answer for it too if roadmaps become frequent (suggestion) .github/workflows/ci.yml
