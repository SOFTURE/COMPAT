---
status: archived
roadmap_item: null
---

# Change: review-minor-findings

Source: the minor findings of the quality and security review in #155 (comment on `master` at 3ba87b1).

Scope:
- `release.yml`: pin the npm used by the OIDC publish job; drop the header line about a moving `vX` tag that no job
  creates (the moving tag was removed on purpose and stays removed);
- every workflow and `action.yml`: pin third-party actions by commit SHA, the tag kept in a comment;
- `action.yml` and README: document that the token reaches the commands the consumer's config runs;
- remove the 11 exported types nobody uses and drop `export` from everything used only inside its own module;
- large modules: record the decision to keep them whole.
Out of scope: behaviour changes; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review comment lists every finding with its location; `knip` (exports, types) and
  `git ls-remote` for the action SHAs are the research (plan.md).
