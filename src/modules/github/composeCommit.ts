import { assignedGithubToken } from "./credentials";
import type { InstanceContext } from "../projects/types";
import { appJwt } from "./app";
import { resolveAppRepository } from "./binding";
import { defaultGithubClient, GithubError, type GithubClient } from "./client";
import { getInstallation } from "./store";

export class ComposeCommitError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function composeWriteUnavailable(project: InstanceContext): string | null {
  if (project.sourceType !== "github") return "Download the patch to apply it to the original Compose file.";
  if (project.githubAuthMode === "app") {
    const id = project.githubInstallationId;
    const installation = id == null ? null : getInstallation(id);
    if (installation?.status === "linked" && installation.permissions["contents"] === "write") return null;
    return "Grant the GitHub App Contents: Read and write access on GitHub, then sync installations in Source control.";
  }
  return assignedGithubToken(project) ? null : "Assign a GitHub token with repository Contents: Read and write access in project settings.";
}

/** Write access is isolated from the installation-wide token used by GitHub reads. */
export async function composeWriteToken(project: InstanceContext, client = defaultGithubClient()): Promise<string> {
  const unavailable = composeWriteUnavailable(project);
  if (unavailable) throw new ComposeCommitError(403, unavailable);
  if (project.githubAuthMode !== "app") return assignedGithubToken(project)!;

  const repo = resolveAppRepository(project.githubInstallationId, project.githubRepositoryId);
  if (repo.fullName.toLowerCase() !== project.githubRepo?.toLowerCase()) {
    throw new ComposeCommitError(409, "The GitHub App repository changed. Refresh the project binding and review the fix again.");
  }
  try {
    const { body } = await client.request<{ token?: string; permissions?: { contents?: string } }>({
      method: "POST",
      path: `/app/installations/${repo.installationId}/access_tokens`,
      bearer: appJwt(),
      body: { repository_ids: [repo.repositoryId], permissions: { contents: "write" } },
    });
    if (!body.token || body.permissions?.contents !== "write") throw new ComposeCommitError(403, "GitHub did not grant Contents write access to the App.");
    return body.token;
  } catch (err) {
    if (err instanceof GithubError && [401, 403, 404, 422].includes(err.status)) {
      throw new ComposeCommitError(403, "GitHub did not grant the App write access to this repository. Check the installation permissions.");
    }
    throw err;
  }
}

export interface ComposeBranch {
  refId: string;
  head: string;
}

/** Bind the review to GitHub's branch identity, including the repository it belongs to. */
export async function readComposeBranch(
  repo: string, branch: string, bearer: string, client = defaultGithubClient(),
): Promise<ComposeBranch> {
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  const { body } = await client.request<{ node_id?: string; ref?: string; object?: { sha?: string } }>({
    path: `/repos/${repo}/git/ref/heads/${ref}`, bearer,
  });
  if (body.ref !== `refs/heads/${branch}` || !body.node_id || !body.object?.sha) {
    throw new ComposeCommitError(409, "Couldn't identify the project's pinned branch on GitHub.");
  }
  return { refId: body.node_id, head: body.object.sha };
}

const commitMutation = `mutation CommitComposeRepair($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;

export async function commitComposeRepair(
  branch: ComposeBranch, repo: string, fileName: string, content: string, bearer: string,
  client: GithubClient = defaultGithubClient(),
): Promise<{ commitSha: string; commitUrl: string }> {
  let response;
  try {
    response = await client.request<{
      data?: { createCommitOnBranch?: { commit?: { oid?: string } } };
      errors?: { message?: string; type?: string }[];
    }>({
      method: "POST", path: "/graphql", bearer,
      body: {
        query: commitMutation,
        variables: { input: {
          branch: { id: branch.refId },
          expectedHeadOid: branch.head,
          message: { headline: "Fix Compose host port mappings for Stackport" },
          fileChanges: { additions: [{ path: fileName, contents: Buffer.from(content).toString("base64") }] },
        } },
      },
    });
  } catch (err) {
    if (err instanceof GithubError && [401, 403, 404].includes(err.status)) {
      throw new ComposeCommitError(403, "GitHub refused the commit. Check the credential's repository access and the pinned branch's rules.");
    }
    throw new ComposeCommitError(502, "GitHub did not confirm the commit. Review the latest branch contents before trying again.");
  }
  const commitSha = response.body.data?.createCommitOnBranch?.commit?.oid;
  if (!commitSha || !/^[a-f0-9]{40}$/i.test(commitSha)) {
    const errors = response.body.errors ?? [];
    if (errors.some((error) => /expected.*(head|oid|branch)|head.*(changed|did not match|does not match)|stale/i.test(error.message ?? "") || error.type === "STALE_DATA")) {
      throw new ComposeCommitError(409, "The pinned branch changed. Review a fresh diff before publishing.");
    }
    throw new ComposeCommitError(403, "GitHub refused the commit. Check Contents write access and the pinned branch's rules, or download the patch.");
  }
  return { commitSha, commitUrl: `${client.webUrl}/${repo}/commit/${commitSha}` };
}
