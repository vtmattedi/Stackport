export const RELEASE_CATALOG_REF = "refs/heads/release-catalog";
export const RELEASE_TAG = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
export const COMMIT_SHA = /^[a-f0-9]{40}$/;

export interface StackportRelease {
  tag: string;
  sha: string;
  publishedAt: string;
  withdrawn: boolean;
}

export interface UpdateTarget {
  sha: string;
  tag?: string;
  /** Install an older release over the running one. Only releases at or above DOWNGRADE_FLOOR qualify. */
  downgrade?: boolean;
}

/** Releases from here on only add to the database schema, so each can run on a database a newer one migrated.
 *  v1.12.0 introduced the instance model, whose migration rewrote the schema; nothing older can read it. */
export const DOWNGRADE_FLOOR = "v1.12.0";

function tagParts(tag: string): number[] {
  return tag.slice(1).split(".").map(Number);
}

export function compareTags(a: string, b: string): number {
  const left = tagParts(a);
  const right = tagParts(b);
  for (let index = 0; index < 3; index++) {
    const difference = (left.at(index) ?? 0) - (right.at(index) ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function canDowngradeTo(tag: string): boolean {
  return compareTags(tag, DOWNGRADE_FLOOR) >= 0;
}

export function readReleaseCatalog(content: string): StackportRelease[] {
  const [header, ...rows] = content.trimEnd().split("\n");
  if (header !== "stackport-releases-v1") throw new Error("The Stackport release catalog has an unsupported format.");
  const seen = new Set<string>();
  const releases = rows.map((row) => {
    const [tag, sha, publishedAt, status, extra] = row.split("\t");
    if (extra !== undefined || !RELEASE_TAG.test(tag) || !COMMIT_SHA.test(sha) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ||
        (status !== "available" && status !== "withdrawn") || seen.has(tag)) {
      throw new Error("The Stackport release catalog contains an invalid row.");
    }
    seen.add(tag);
    return { tag, sha, publishedAt, withdrawn: status === "withdrawn" };
  });
  return releases.sort((a, b) => b.tag.localeCompare(a.tag, "en", { numeric: true }));
}
