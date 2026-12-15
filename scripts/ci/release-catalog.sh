#!/usr/bin/env bash
# Catalog rows are tag, commit, publication date and availability, separated by tabs.
set -euo pipefail
action="$1"
tag="$2"
[[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
ref=refs/heads/release-catalog
parent="$(git ls-remote origin "$ref" | cut -f1)"
catalog="$(mktemp)"
trap 'rm -f "$catalog"' EXIT
if [[ -n "$parent" ]]; then
  git fetch --quiet --no-tags origin "$parent"
  git show "$parent:releases.tsv" > "$catalog"
else
  printf 'stackport-releases-v1\n' > "$catalog"
fi
row="$(awk -F '\t' -v tag="$tag" '$1 == tag {print}' "$catalog")"

case "$action" in
  publish)
    sha="$3"
    date="$4"
    [[ "$sha" =~ ^[0-9a-f]{40}$ && "$date" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]
    if [[ -n "$row" ]]; then
      # Publishing is retryable, including after a version has been withdrawn.
      [[ "$(cut -f2 <<< "$row")" == "$sha" ]] || { echo "$tag already names another release." >&2; exit 1; }
      [[ "$(cut -f4 <<< "$row")" == available ]] || { echo "$tag was withdrawn and cannot be promoted." >&2; exit 1; }
      exit 0
    fi
    printf '%s\t%s\t%s\tavailable\n' "$tag" "$sha" "$date" >> "$catalog"
    ;;
  withdraw)
    [[ -n "$row" ]] || { echo "$tag is missing from the catalog." >&2; exit 1; }
    [[ "$(cut -f4 <<< "$row")" != withdrawn ]] || exit 0
    awk -F '\t' -v OFS='\t' -v tag="$tag" '$1 == tag {$4 = "withdrawn"} {print}' "$catalog" > "$catalog.next"
    mv "$catalog.next" "$catalog"
    ;;
  *) exit 2 ;;
esac

blob="$(git hash-object -w "$catalog")"
tree="$(printf '100644 blob %s\treleases.tsv\n' "$blob" | git mktree)"
parents=()
if [[ -n "$parent" ]]; then parents=(-p "$parent"); fi
commit="$(git -c user.name='stackport-release[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit-tree "$tree" "${parents[@]}" -m "$action $tag" -m "${RELEASE_REASON:-}")"
git push origin "$commit:$ref"
