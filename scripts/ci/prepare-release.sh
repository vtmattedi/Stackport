#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/release-version.sh"
base="$1"
candidate="$(git rev-parse HEAD)"
[[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$candidate" ]] || exit 0

version="$(version_at "$base")"
next="$(next_release_version "$base" "$candidate")"
major=false
if [[ "${next%%.*}" != "${version%%.*}" ]]; then major=true; fi

branch="release/next"
remote="$(git ls-remote origin "refs/heads/$branch" | cut -f1)"
pr="$(gh pr list --state open --base main --head "$branch" --json number --jq '.[0].number // empty')"
if [[ -n "$remote" ]]; then
  git fetch --quiet --no-tags origin "$remote"
fi
if [[ "$major" == true && -n "$pr" ]] && [[ "$(gh pr view "$pr" --json autoMergeRequest --jq '.autoMergeRequest != null')" == true ]]; then
  gh pr merge "$pr" --disable-auto
fi
if [[ -z "$remote" || "$(git rev-parse "$remote^")" != "$candidate" || "$(version_at "$remote")" != "$next" ]]; then
  git switch -c "$branch"
  node scripts/set-release-version.cjs "$next"
  git -c user.name='stackport-release[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -am "chore: release v$next"
  git push "--force-with-lease=refs/heads/$branch:$remote" origin "HEAD:refs/heads/$branch"
  remote="$(git rev-parse HEAD)"
fi
if [[ -z "$pr" ]]; then
  pr="$(gh pr create --base main --head "$branch" --title "Release v$next" \
    --body "This PR synchronizes the release version. CI tests the merged release commit before publishing its tag and release notes.")"
else
  gh pr edit "$pr" --title "Release v$next"
fi
if [[ "$major" == false && "${AUTO_MERGE_RELEASES:-false}" == true ]]; then
  gh pr merge "$pr" --auto --squash --match-head-commit "$remote" || echo "Release PR is ready for the repository's normal merge flow."
fi
