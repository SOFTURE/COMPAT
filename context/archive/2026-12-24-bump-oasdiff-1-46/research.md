# Research: bump-oasdiff-1-46

- Latest tag (`git ls-remote`): v1.46.0. Archive checksums from the release's `checksums.txt`, all five verified with
  `sha256sum -c`; binary checksums taken from the extracted, verified archives.
- `oasdiff checks changelog` 1.33 vs 1.46: 60 more checks. New warnings by themselves:
  `api-security-component-{oauth-refresh,oauth-token,oauth,openid-connect}-url-changed`,
  `request-{optional,required}-property-became-read-only`, `request-parameter-property-removed`. `classify.ts`
  `WARNING_CHECK` must list them (guarded by `test/e2e/openapi.test.ts`).
- New detections that close README "not compared" gaps: `additionalProperties` narrowed, the header name of an `apiKey`
  scheme, an operation that loses its `security: []`. A response header's type change is listed as info.
- `response-mediatype-enum-value-added` (new): oasdiff compares an enum that is the whole response body itself, once
  per media type, and not behind a nullable `allOf` reference. With COMPAT's `whole-body` property repeat it doubled
  each finding.
- A change of a schema used in several places is now reported once: ``(shared schema: `X`, also at `...`)``, which
  leaked the internal `compat__N` name of the aligned specs.
- oasdiff now gives the revision line of a change too (more evidence per finding).
- `--flatten-params` is deprecated in 1.46 (path-level parameters are always checked) but still accepted.
