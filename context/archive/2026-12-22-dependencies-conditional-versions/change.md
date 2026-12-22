---
status: archived
roadmap_item: null
---

# Change: dependencies-conditional-versions

Source: issue #178 (review loop). Important (round 10): a package version that takes its value from a conditional MSBuild property (`$(EfVersion)` per target framework) read the same at both refs, so an upgrade of it, a major one too, gave no finding.

Scope: `src/layers/dependencies` (`read-nuget.ts`, `msbuild-properties.ts`, `classify.ts`, `declaration.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: the value for one target framework went from 9.0.0 to 9.0.1 and the layer reported nothing.
