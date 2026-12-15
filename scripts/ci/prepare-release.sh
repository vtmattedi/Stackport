#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/release-version.sh"
base="$1"
candidate="$(git rev-parse HEAD)"
[[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$candidate" ]] || exit 0

next="$(next_release_version "$base" "$candidate")"

branch="release/next"
remote="$(git ls-remote origin "refs/heads/$branch" | cut -f1)"
pr="$(gh pr list --state open --base main --head "$branch" --json number --jq '.[0].number // empty')"
if [[ -n "$remote" ]]; then
  git fetch --quiet --no-tags origin "$remote"
fi
if [[ -z "$remote" || "$(git rev-parse "$remote^")" != "$candidate" || "$(version_at "$remote")" != "$next" ]]; then
  git switch -c "$branch"
  node scripts/set-release-version.cjs "$next"
  git -c user.name='stackport-release[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -am "chore: release v$next"
  git push "--force-with-lease=refs/heads/$branch:$remote" origin "HEAD:refs/heads/$branch"
fi
if [[ -z "$pr" ]]; then
  if ! gh pr create --base main --head "$branch" --title "Release v$next" \
    --body "This PR synchronizes the release version. CI tests the merged release commit before publishing its tag and release notes."; then
    echo "::error::The release branch is ready. Open its PR with an account that can create pull requests." >&2
    exit 1
  fi
else
  gh pr edit "$pr" --title "Release v$next"
fi
