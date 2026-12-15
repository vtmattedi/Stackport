#!/usr/bin/env bash
set -euo pipefail
scripts="$(dirname "${BASH_SOURCE[0]}")"
source "$scripts/release-version.sh"

base="$1"
head="$(git rev-parse HEAD)"
current="$(version_at "$base")"
candidate="$(version_at "$head")"
bash "$scripts/version-gate.sh" "" "$candidate" "$current" >&2
echo "sha=$base"

if [[ "$candidate" == "$current" ]]; then
  if [[ "$base" != "$head" ]]; then echo prepare=true; fi
  exit 0
fi

release_sha="$(release_commit "$candidate")"
git merge-base --is-ancestor "$base" "$release_sha"
minimum="$(next_release_version "$base" "$release_sha")"
if [[ "$(printf '%s\n%s\n' "$minimum" "$candidate" | sort -V | tail -n1)" == "$candidate" ]]; then
  echo "candidate=$release_sha"
  echo release=true
else
  echo "::warning::v$candidate is too low for the merged changes (minimum v$minimum). Preparing a corrected release PR." >&2
  echo prepare=true
fi
