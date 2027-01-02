# Research: reuse-tested-tree-on-master

- **Equal trees are not enough.** Pull request CI tests the head merged into `master` as it was at that moment, not the
  head. A change that landed on `master` and was reverted before the merge would leave the trees equal and the tested
  tree different. The proof needed: every `master` commit the head does not contain has the tree of its merge base with
  the head. Then the tested merge had the tree of the head, whenever it ran.
- **Coverage:** 59 of the last 60 merges pass that test; the other one merged a real change from `master`.
- **Reading the run:** a run's `pull_requests` is empty once the pull request is closed, so the base branch comes from
  `commits/<head>/pulls`, and the verdict from the runs of `ci.yml` on that head.
- **Unknown settled, readers:** `wt-main-ci.py` judges the run's conclusion. A run with skipped jobs ends `success`,
  which it reads as green. `master` has no required checks.
- **Unknown settled, place:** a job of its own on `ubuntu-slim`. Inside `context-doctor` the gates of every pull
  request would wait for the doctor.
- **Roadmap merges:** the roadmap-sync commit starts CI by a manual run, which tests in full.
