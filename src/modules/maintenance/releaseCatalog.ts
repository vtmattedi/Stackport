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
