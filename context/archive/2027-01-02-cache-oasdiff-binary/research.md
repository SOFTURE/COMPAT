# Research: cache-oasdiff-binary

- `go install` of oasdiff takes 23 to 24 s of a gates job of about 97 s (pull request #254).
- **Cache scope:** a cache written by a pull request is readable by that pull request only; one written on `master` is
  readable by all. Since CU-2 most pushes to `master` skip the gates, so the shared cache is filled by the full runs
  there: the one after a roadmap sync, a manual run, or a push without a tested tree. GitHub drops a cache unread for
  7 days; then the next pull request compiles, as before.
- **Mechanism at hand:** the pinned `setup-go` caches Go's module and build cache, keyed by OS, architecture, Go version
  and the hash of a named file. With both restored `go install` only links.
- `src/layers/openapi/oasdiff-download.ts` pins the oasdiff version, so its hash changes when the version does.
