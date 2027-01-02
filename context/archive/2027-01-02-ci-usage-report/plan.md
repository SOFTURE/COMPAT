# Plan: ci-usage-report

Input: change.md, research.md. Complexity: small.

## Goal
1. a script reports minutes, jobs, runner and estimated cost per workflow and job, minutes per trigger, re-runs and
   cancelled jobs, for any window;
2. `ci-usage.yml` runs it weekly and on demand on `ubuntu-slim` and writes the job summary;
3. above the threshold the run opens an issue, or comments on the one still open;
4. the queued roadmap `ci-usage` holds the savings with minutes per week and risks;
5. existing workflows are unchanged.

## Decisions (auto)
- **Own script now, replaced later:** the package has no report yet; the workflow header names the issue to watch.
- **Threshold 300 minutes per 7 days:** ordinary weeks took 52 to 162, the busy one 1045. It is an input, scaled to the
  window.
- **Job summary, not a file in `docs/`:** a weekly commit would itself start every workflow on `master`.
- **Ubicloud is priced at the premium rate** (a new account's default), so the estimate errs high.
- **The roadmap rides in this pull request:** the issue asks for both, and the roadmap rests on this measurement.

## Risks and rollback
- GitHub disables schedules in a public repository after 60 days without activity. Rollback: remove the workflow.
- A workflow can be dispatched only from the default branch, so its first run follows the merge; the result goes on #249.

## Progress
- [x] Script and unit tests, with one run of the script against a stand-in `gh` (paging, summary, outputs)
- [x] Script run on the live API: last 7 days 121 min, equal to an independent count from the jobs API
- [x] Workflow on `ubuntu-slim`, weekly and on demand, with the finding step
- [x] Queued roadmap and its backlog entries; `doctor` exits 0
- [x] Gates: typecheck, lint, test (real oasdiff), build, test:pack
