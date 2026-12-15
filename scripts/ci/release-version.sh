#!/usr/bin/env bash

version_at() {
  git show "$1:package.json" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version'
}

next_release_version() {
  local base="$1" head="$2" version changes major minor patch
  version="$(version_at "$base")" || return 1
  changes="$(git log --format='%s%n%b' "$base..$head")" || return 1
  IFS=. read -r major minor patch <<< "$version"
  if grep -Eq '^[[:alpha:]]+(\([^)]*\))?!:|^BREAKING[ -]CHANGE:' <<< "$changes"; then
    printf '%s.0.0\n' "$((major + 1))"
  elif grep -Eq '^feat(\([^)]*\))?:' <<< "$changes"; then
    printf '%s.%s.0\n' "$major" "$((minor + 1))"
  else
    printf '%s.%s.%s\n' "$major" "$minor" "$((patch + 1))"
  fi
}

release_commit() {
  local version="$1" commits commit parent_version
  # Merge diffs participate in pickaxe matching. Explicitly suppress their output.
  commits="$(git log --first-parent --diff-merges=first-parent --no-patch --format=%H -G '"version"[[:space:]]*:' -- package.json)" || return 1
  while IFS= read -r commit; do
    [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || continue
    [[ "$(version_at "$commit")" == "$version" ]] || continue
    parent_version="$(version_at "$commit^" 2>/dev/null)" || parent_version=""
    if [[ "$parent_version" != "$version" ]]; then
      printf '%s\n' "$commit"
      return
    fi
  done <<< "$commits"
  echo "Cannot identify the commit that introduced v$version." >&2
  return 1
}
