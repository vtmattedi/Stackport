/* eslint-disable security/detect-non-literal-fs-filename -- files are selected from the project's top-level files or written to a private staging directory. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { basicAuthHeader, buildGitEnv, gitCredentialProblem, gitUrlScope } from "../../shared/gitAuth";
import { commitComposeRepair, ComposeCommitError, composeWriteToken, composeWriteUnavailable, readComposeBranch, type ComposeBranch } from "../github/composeCommit";
import { defaultGithubClient, GithubError } from "../github/client";
import { assignedGithubToken, projectGithubCloneCredential } from "../github/credentials";
import { listRoutedServiceNames } from "../ingress/domains";
import { isIngressIsolated } from "../ingress/isolationState";
import { isValidBranchName } from "../projects/branchName";
import { listProjectEnvFiles } from "../projects/envFiles";
import type { InstanceContext } from "../projects/types";
import { expectedComposeProjectName, projectRepoDir } from "../projects/workspace";
import { validateComposePolicy, validateResolvedComposePolicy } from "./compose/policy";
import { applyStackportProxyNetwork } from "./compose/networking";
import { resolveComposePreview } from "./compose/preview";
import { scanComposeFileReferences } from "./compose/references";
import { suggestComposePortRepair, type PortRepair } from "./compose/repair";
import { loadYamlDoc } from "./compose/yaml";
import { resolveComposeConfigDetailed, scanComposeFiles } from "./operations";
import { getInstance } from "../projects/instances";

const git = promisify(execFile);
const MAX_COMPOSE_BYTES = 256 * 1024;
const REVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_REVIEWS = 50;

interface Review {
  fileName: string;
  repo: string;
  branch: ComposeBranch;
  content: string;
  projectId: number;
  fingerprint: string;
  actor: string;
  expiresAt: number;
}

const pendingReviews = new Map<string, Review>();
const reviewing = new Set<number>();

export interface ComposeRepairPreview {
  fileName: string;
  repository: string | null;
  branch: string | null;
  head: string | null;
  changes: PortRepair[];
  patch: string | null;
  note?: string;
  validation: { ok: boolean; issues: string[] } | null;
  confirmationId: string | null;
  publishUnavailable: string | null;
}

function repairIngress(projectId: number): { services: string[]; isolated: boolean } {
  return { services: listRoutedServiceNames(projectId), isolated: isIngressIsolated(projectId) };
}

function repairFingerprint(project: InstanceContext, ingress = repairIngress(project.id)): string {
  return JSON.stringify([
    project.sourceType, project.githubRepo, project.desiredBranch, project.composeFile,
    project.githubAuthMode, project.githubInstallationId, project.githubRepositoryId, project.githubCredentialId, project.credentialId,
    project.name, project.isPrimary, project.envMode, ingress, listProjectEnvFiles(project.id).map(({ id, relativePath, updatedAt }) => [id, relativePath, updatedAt]),
  ]);
}

async function clonePinnedBranch(project: InstanceContext, repoPath: string): Promise<{ branch: string; head: string; bearer: string | null }> {
  const branch = project.desiredBranch!;
  const repo = project.githubRepo;
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.split("/").some((part) => part === "." || part === "..") ||
      !isValidBranchName(branch)) {
    throw new ComposeCommitError(409, "Set a valid repository and pinned branch in project settings.");
  }
  const credential = await projectGithubCloneCredential(project);
  const bearer = project.githubAuthMode === "app" ? credential?.token ?? null : assignedGithubToken(project);
  // Legacy assigned tokens can still read the checkout using GitHub's token username.
  const auth = credential ? basicAuthHeader(credential.username, credential.token) : bearer && basicAuthHeader("x-access-token", bearer);
  if (auth && await gitCredentialProblem()) throw new ComposeCommitError(409, "Update Git before reviewing a private repository.");
  const url = `${defaultGithubClient().webUrl}/${repo}.git`;
  const env = buildGitEnv(process.env, auth, gitUrlScope(url));
  try {
    await git("git", ["-c", "credential.helper=", "clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags", "--branch", branch, "--", url, repoPath],
      { env, timeout: 60_000 });
    const { stdout: ref } = await git("git", ["symbolic-ref", "HEAD"], { cwd: repoPath, timeout: 10_000 });
    if (ref.trim() !== `refs/heads/${branch}`) throw new Error("The clone did not check out a branch.");
    const { stdout: head } = await git("git", ["rev-parse", "HEAD"], { cwd: repoPath, timeout: 10_000 });
    if (!/^[a-f0-9]{40}$/i.test(head.trim())) throw new Error("Invalid Git commit.");
    return { branch, head: head.trim(), bearer };
  } catch {
    throw new ComposeCommitError(409, "Couldn't read the pinned GitHub branch. Check that it exists and the project credential can read it.");
  }
}

async function readComposeSource(project: InstanceContext, repoPath: string, fileName: string): Promise<string> {
  if (/[\r\n]/.test(fileName) || !(await scanComposeFiles(repoPath)).includes(fileName)) {
    throw new ComposeCommitError(409, "The selected Compose file is missing from the project source.");
  }
  let bytes: Buffer;
  if (project.sourceType === "github") {
    // Read the authored blob, including its original line endings. Deployments can modify the working copy.
    try {
      ({ stdout: bytes } = await git("git", ["cat-file", "blob", `HEAD:${fileName}`],
        { cwd: repoPath, timeout: 10_000, encoding: "buffer", maxBuffer: MAX_COMPOSE_BYTES }));
    } catch {
      throw new ComposeCommitError(409, "Couldn't read the committed Compose file for repair. The file must be at most 256 KiB.");
    }
  } else {
    const source = path.join(repoPath, fileName);
    if ((await fs.lstat(source)).size > MAX_COMPOSE_BYTES) throw new ComposeCommitError(409, "The Compose file is too large to review.");
    bytes = await fs.readFile(source);
  }
  const decoded = bytes.toString("utf8");
  if (bytes.length > MAX_COMPOSE_BYTES || !Buffer.from(decoded).equals(bytes) || decoded.includes("\0")) {
    throw new ComposeCommitError(409, "The Compose file must be UTF-8 and at most 256 KiB to review.");
  }
  return decoded;
}

async function makePatch(workspace: string, fileName: string, before: string, after: string): Promise<string> {
  const original = path.join(workspace, "a");
  const repaired = path.join(workspace, "b");
  await Promise.all([fs.mkdir(original), fs.mkdir(repaired)]);
  await Promise.all([fs.writeFile(path.join(original, fileName), before), fs.writeFile(path.join(repaired, fileName), after)]);
  try {
    await git("git", ["-c", "core.autocrlf=false", "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color",
      "--no-prefix", "--text", "--", `a/${fileName}`, `b/${fileName}`], { cwd: workspace, timeout: 10_000, maxBuffer: 2 * MAX_COMPOSE_BYTES + 4096 });
  } catch (err) {
    const diff = err as NodeJS.ErrnoException & { stdout?: string };
    if (Number(diff.code) === 1 && diff.stdout) return diff.stdout;
    throw err;
  }
  throw new Error("The proposed repair did not produce a diff.");
}

async function validateRepair(
  project: InstanceContext, repoPath: string, fileName: string, content: string, ingress: ReturnType<typeof repairIngress>,
): Promise<NonNullable<ComposeRepairPreview["validation"]>> {
  const inputs = await scanComposeFileReferences(repoPath, fileName);
  const issues = [...validateComposePolicy(loadYamlDoc(content)).violations, ...inputs.violations]
    .map((v) => `${v.section ?? "services"}.${v.service}.${v.key} — ${v.fix}`);
  if (issues.length) return { ok: false, issues };
  const namespace = expectedComposeProjectName(project);
  const { resolution, previewDir } = await resolveComposePreview(project, repoPath, inputs, async (directory) => {
    if (ingress.services.length) {
      const network = await applyStackportProxyNetwork(directory, fileName, ingress.services, project.id, ingress.isolated);
      if (!network.ok) return { ok: false, reason: network.message };
    }
    return resolveComposeConfigDetailed(directory, fileName, namespace);
  }, { fileName, content });
  if (!resolution.ok) {
    return { ok: false, issues: ["Docker Compose could not resolve the repaired file. Check its file references, the saved environment, and the project's ingress routes."] };
  }

  const resolved = validateResolvedComposePolicy(resolution.doc, {
    projectDir: repoPath, previewDir, projectId: project.id, branchNamespace: !project.isPrimary ? namespace : undefined,
  });
  // Resolved config may contain interpolated secrets. Only return the locations of violations.
  return { ok: resolved.ok, issues: resolved.violations.map((v) => `${v.section ?? "services"}.${v.service}.${v.key} — Check this setting against the Compose policy.`) };
}

function rememberReview(review: Review): string {
  const now = Date.now();
  for (const [id, existing] of pendingReviews) {
    if (existing.expiresAt <= now || (existing.actor === review.actor && existing.projectId === review.projectId)) pendingReviews.delete(id);
  }
  const oldest = pendingReviews.keys().next().value;
  if (pendingReviews.size >= MAX_PENDING_REVIEWS && oldest) pendingReviews.delete(oldest);
  const id = randomUUID();
  pendingReviews.set(id, review);
  return id;
}

export async function previewComposeRepair(project: InstanceContext, actor: string): Promise<ComposeRepairPreview> {
  if (!project.composeFile) throw new ComposeCommitError(409, "Select a Compose file in project settings first.");
  if (reviewing.has(project.id)) throw new ComposeCommitError(409, "A Compose repair preview is already loading for this project.");
  reviewing.add(project.id);
  const fileName = project.composeFile;
  let workspace: string | undefined;
  try {
    const ingress = repairIngress(project.id);
    const fingerprint = repairFingerprint(project, ingress);
    workspace = await fs.mkdtemp(path.join(tmpdir(), "stackport-compose-repair-"));
    const remote = project.sourceType === "github" && !!project.desiredBranch;
    const repoPath = remote ? path.join(workspace, "source") : projectRepoDir(project);
    const source = remote ? await clonePinnedBranch(project, repoPath) : null;
    const before = await readComposeSource(project, repoPath, fileName);
    const suggestion = suggestComposePortRepair(before);
    const preview: ComposeRepairPreview = {
      fileName, repository: project.githubRepo, branch: source?.branch ?? null, head: source?.head ?? null,
      changes: suggestion.changes, note: suggestion.note, patch: null, validation: null, confirmationId: null,
      publishUnavailable: null,
    };
    if (!suggestion.changes.length) return preview;
    preview.patch = await makePatch(workspace, fileName, before, suggestion.content);
    preview.validation = await validateRepair(project, repoPath, fileName, suggestion.content, ingress);
    preview.publishUnavailable = project.sourceType === "github" && !source
      ? "Set the project's pinned GitHub branch in project settings to publish."
      : composeWriteUnavailable(project);
    if (!preview.validation.ok || preview.publishUnavailable || !source?.bearer || !project.githubRepo) return preview;

    let branch: ComposeBranch;
    try { branch = await readComposeBranch(project.githubRepo, source.branch, source.bearer); }
    catch (err) {
      if (!(err instanceof GithubError)) throw err;
      preview.publishUnavailable = "GitHub couldn't verify the pinned branch for publishing. Check the repository credential or download the patch.";
      return preview;
    }
    if (branch.head !== source.head) throw new ComposeCommitError(409, "The pinned branch changed while the preview loaded. Review it again.");
    const current = getInstance(project.id);
    if (!current || repairFingerprint(current) !== fingerprint) {
      throw new ComposeCommitError(409, "The project settings changed while the preview loaded. Review it again.");
    }
    preview.confirmationId = rememberReview({
      fileName, repo: project.githubRepo, branch, content: suggestion.content,
      projectId: project.id, fingerprint, actor, expiresAt: Date.now() + REVIEW_TTL_MS,
    });
    return preview;
  } finally {
    reviewing.delete(project.id);
    if (workspace) await fs.rm(workspace, { recursive: true, force: true });
  }
}

export async function publishComposeRepair(projectId: number, actor: string, confirmationId: string): Promise<{ commitSha: string; commitUrl: string }> {
  const review = pendingReviews.get(confirmationId);
  if (!review || review.actor !== actor || review.projectId !== projectId || review.expiresAt <= Date.now()) {
    throw new ComposeCommitError(409, "This review expired or was already used. Review the Compose fix again.");
  }
  pendingReviews.delete(confirmationId);
  const assertCurrentSource = (): InstanceContext => {
    const project = getInstance(projectId);
    if (!project || repairFingerprint(project) !== review.fingerprint) {
      throw new ComposeCommitError(409, "The project's source, environment, or ingress settings changed. Review the Compose fix again.");
    }
    return project;
  };
  const token = await composeWriteToken(assertCurrentSource());
  assertCurrentSource();
  return commitComposeRepair(review.branch, review.repo, review.fileName, review.content, token);
}
