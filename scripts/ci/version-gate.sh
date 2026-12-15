#!/usr/bin/env bash
# Ordinary PRs carry the current version. A generated release PR advances it.
set -euo pipefail
branch="$1"
head="$2"
base="$3"

plain='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
if ! [[ "$head" =~ $plain && "$base" =~ $plain ]]; then
  echo "Version gate: expected plain versions such as 1.3.9, got head='$head' base='$base'." >&2
  exit 1
fi
if [ "$(printf '%s\n%s\n' "$base" "$head" | sort -V | tail -n 1)" != "$head" ]; then
  echo "Version gate: $head is older than main's $base." >&2
  exit 1
fi
case "$branch" in
  release/next)
    [[ "$head" != "$base" ]] || { echo "Version gate: the release PR must advance the version." >&2; exit 1; } ;;
  release/v*)
    if [[ "$branch" != "release/v$head" || "$head" == "$base" ]]; then
      echo "Version gate: a release branch must name a new version matching package.json." >&2
      exit 1
    fi ;;
  "") ;; # The promotion planner compares a merged release against stable.
  *)
    [[ "$head" == "$base" ]] || { echo "Version gate: only release PRs may change the version." >&2; exit 1; } ;;
esac
echo "Version gate: $head (main is $base)."
