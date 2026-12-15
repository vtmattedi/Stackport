#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/release-version.sh"
base="$1"
candidate="$(git rev-parse HEAD)"
[[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$candidate" ]] || exit 0

minimum="$(next_release_version "$base" "$candidate")"
requested="${2:-}"

branch="release/next"
remote="$(git ls-remote origin "refs/heads/$branch" | cut -f1)"
pr="$(gh pr list --state open --base main --head "$branch" --json number --jq '.[0].number // empty')"
if [[ -n "$remote" ]]; then
  git fetch --quiet --no-tags origin "$remote"
fi
previous_request=""
if [[ -n "$remote" ]]; then
  main_version="$(version_at "$candidate")"
  branch_version="$(version_at "$remote")"
  if [[ "$branch_version" != "$main_version" &&
        "$(printf '%s\n%s\n' "$main_version" "$branch_version" | sort -V | tail -n1)" == "$branch_version" ]]; then
    previous_request="$(git log -1 --format=%B "$remote" | git interpret-trailers --parse | sed -n 's/^Stackport-Requested-Version: //p')"
  fi
fi
requested="${requested:-$previous_request}"
next="$minimum"
commit_body=()
if [[ -n "$requested" ]]; then
  requested="${requested#v}"
  part='(0|[1-9][0-9]*)'
  if [[ "$requested" =~ ^$part\.$part$ ]]; then requested="$requested.0"; fi
  if ! [[ "$requested" =~ ^$part\.$part\.$part$ ]] ||
     [[ "$(printf '%s\n%s\n' "$minimum" "$requested" | sort -V | tail -n1)" != "$requested" ]]; then
    echo "::error::Choose a release version at or above v$minimum." >&2
    exit 1
  fi
  next="$requested"
  commit_body=(-m "Stackport-Requested-Version: $requested")
fi
if [[ -z "$remote" || "$(git rev-parse "$remote^")" != "$candidate" || "$(version_at "$remote")" != "$next" || "$previous_request" != "$requested" ]]; then
  git switch -c "$branch"
  node scripts/set-release-version.cjs "$next"
  git -c user.name='stackport-release[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -am "chore: release v$next" "${commit_body[@]}"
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
