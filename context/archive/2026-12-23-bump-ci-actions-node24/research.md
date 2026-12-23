# Research: bump-ci-actions-node24

Latest tags (`git ls-remote`) and the runtime in each tag's `action.yml`:

| Action | Was | Now | SHA | Runtime |
| --- | --- | --- | --- | --- |
| checkout | v4.4.0 | v7.0.1 | 3d3c42e5aac5ba805825da76410c181273ba90b1 | node24 |
| setup-node | v4.4.0 | v7.2.0 | 8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce | node24 |
| setup-go | v5.6.0 | v7.1.0 | d8cbb8045d7f43706b9177cceb36c1f91a6644d5 | node24 |
| upload-artifact | v4.6.2 | v7.0.2 | cf430e030ddbb5b0abf93d22962f4752f3646cd9 | node24 |
| download-artifact | v4.3.0 | v8.0.2 | 9000827ccba6bdab643e8b6fd33ac0654aef8333 | node24 |

Breaking changes that touch this repository:
- setup-node v5/v6: caching turns on by itself when `package.json` names npm as `packageManager`. The workflows set
  `cache: npm` already; `action.yml` runs in a caller's repository and installs nothing, so it sets
  `package-manager-cache: false`.
- setup-node v7: no placeholder `NODE_AUTH_TOKEN` any more, while the `.npmrc` it writes for `registry-url` still reads
  it. The publish jobs therefore set `NODE_AUTH_TOKEN` at job level: empty in `publish-npm` (OIDC first, the script
  sets `NPM_TOKEN` itself), `GITHUB_TOKEN` in `publish-github`.
- setup-go v6/v7, upload-artifact v5-v7, download-artifact v5-v8: only new inputs with old-compatible defaults
  (`archive: true`, `skip-decompress: false`, `digest-mismatch: error`); download by name is unchanged.
