#!/usr/bin/env bash
# Says whether the pull request CI already tested exactly the files of the commit on the main branch, so ci.yml can skip
# a second run of the same gates. Writes `tested=true` to GITHUB_OUTPUT only when every check below holds; a check that
# fails, or cannot be made, writes `tested=false`, and CI runs in full. Needs the full commit history (fetch-depth: 0).
#
# usage: find-tested-tree.sh <commit>   (env: GITHUB_REPOSITORY, GITHUB_OUTPUT, MAIN_BRANCH, GH_TOKEN for `gh`)
set -uo pipefail

finish() {
  echo "tested=$1: $2"
  echo "tested=$1" >> "${GITHUB_OUTPUT}"
  exit 0
}

get_tree() { git rev-parse --verify --quiet "$1^{tree}"; }

COMMIT=$(git rev-parse --verify --quiet "$1^{commit}") || finish false "$1 is not a commit here"
read -r -a PARENTS <<< "$(git log -1 --format=%P "${COMMIT}")"
[ "${#PARENTS[@]}" -eq 2 ] || finish false "not a merge of one pull request"
BASE="${PARENTS[0]}"
HEAD="${PARENTS[1]}"

TREE=$(get_tree "${COMMIT}") || finish false "the tree of the merge cannot be read"
[ "${TREE}" = "$(get_tree "${HEAD}")" ] || finish false "the merge differs from the pull request head"

# Pull request CI tests the head merged into the main branch as it was then, which is some commit on its first-parent
# line. When each of those holds nothing the head lacks, that merge had the tree of the head, whichever it was.
LINE=$(git rev-list --first-parent "${BASE}" "^${HEAD}") || finish false "the history cannot be read"
for MAIN_COMMIT in ${LINE}; do
  SHARED=$(git merge-base --all "${MAIN_COMMIT}" "${HEAD}") || finish false "no common history with ${MAIN_COMMIT}"
  [ "$(get_tree "${SHARED}")" = "$(get_tree "${MAIN_COMMIT}")" ] \
    || finish false "the main branch had changes at ${MAIN_COMMIT} that the pull request head lacks"
done

API="repos/${GITHUB_REPOSITORY}"
PULLS=$(gh api "${API}/commits/${HEAD}/pulls" --jq '.[] | "\(.base.ref) \(.head.sha) \(.merge_commit_sha)"') \
  || finish false "the pull request cannot be read"
[ "${PULLS}" = "${MAIN_BRANCH} ${HEAD} ${COMMIT}" ] || finish false "${HEAD} is not the head of exactly the merged pull request"

# The newest run decides. One that passed only on a re-run proves an intermittent test, not a tested tree.
RUN=$(gh api "${API}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=100" \
  --jq '.workflow_runs | max_by(.run_number) | "\(.status) \(.conclusion) \(.run_attempt)"') \
  || finish false "the CI runs of ${HEAD} cannot be read"
[ "${RUN}" = "completed success 1" ] || finish false "the pull request CI is not green on its first attempt (${RUN})"

finish true "pull request CI tested tree ${TREE} on ${HEAD}"
