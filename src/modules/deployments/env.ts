/* eslint-disable security/detect-non-literal-fs-filename -- all deployment file paths are checked against their checkout or owned by Stackport. */
import { execFile } from "child_process";
import * as fs from "fs/promises";
import * as path from "path";
import { promisify } from "util";
import { clearEnvRemovals, envFileFingerprint, listProjectEnvFiles, normalizeEnvRelativePath, pendingEnvRemovals, renderEnvFile, type ProjectEnvFile } from "../projects/envFiles";
import type { InstanceContext } from "../projects/types";
import { deployRoot } from "../projects/workspace";
import { resolveContainedPath } from "../../shared/safePath";

const git = promisify(execFile);

type EnvRemoval = { relativePath: string; restore: boolean };

function envInventoryPath(projectId: number): string {
  return path.join(deployRoot(), ".stackport", String(projectId), "env-files.json");
}

async function readEnvInventory(journal: string): Promise<string[]> {
  try {
    const data: unknown = JSON.parse(await fs.readFile(journal, "utf8"));
    if (!Array.isArray(data) || data.some((item) => typeof item !== "string" || normalizeEnvRelativePath(item) !== item)) {
      throw new Error("The deployment's env file inventory is invalid.");
    }
    return data as string[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return [];
  }
}

async function planEnvRemovals(
  project: InstanceContext, repoPath: string, desired: Set<string>, previous: string[], pending: ReturnType<typeof pendingEnvRemovals>,
): Promise<EnvRemoval[]> {
  const managed = new Set(previous);
  const candidates = new Map(pending.map(({ relativePath, fingerprint }) => [relativePath, fingerprint]));
  for (const relative of managed) candidates.set(relative, null);
  const removals: EnvRemoval[] = [];
  for (const [relativePath, fingerprint] of candidates) {
    if (desired.has(relativePath)) continue;
    if (normalizeEnvRelativePath(relativePath) !== relativePath) throw new Error("Invalid path in deployment env cleanup.");
    const target = resolveContainedPath(repoPath, relativePath);
    if (!target) throw new Error(`Env path escapes repository: ${relativePath}`);
    const restore = project.sourceType === "github" && await git("git", ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", relativePath], { cwd: repoPath, timeout: 15_000 })
      .then(() => true, (err: NodeJS.ErrnoException) => {
        if (Number(err.code) === 1) return false;
        throw err;
      });
    if (restore || managed.has(relativePath) || await matchesLegacyEnvFile(target, fingerprint)) {
      removals.push({ relativePath, restore });
    }
  }
  return removals;
}

/** The same pending env changes deploy will apply, without modifying the checkout or its inventory. */
export async function getDeploymentEnvChanges(project: InstanceContext, repoPath: string): Promise<{ files: ProjectEnvFile[]; removals: EnvRemoval[] }> {
  const previous = await readEnvInventory(envInventoryPath(project.id));
  const files = listProjectEnvFiles(project.id);
  const pending = pendingEnvRemovals(project.id);
  const removals = await planEnvRemovals(project, repoPath, new Set(files.map((file) => file.relativePath)), previous, pending);
  return { files, removals };
}

export async function readTrackedDeploymentEnv(repoPath: string, relativePath: string): Promise<Buffer> {
  const { stdout } = await git("git", ["cat-file", "--filters", `HEAD:${relativePath}`], { cwd: repoPath, encoding: "buffer", timeout: 15_000 });
  return stdout;
}

export async function writeEnvFiles(repoPath: string, envFiles: ProjectEnvFile[]): Promise<string[]> {
  const written: string[] = [];
  for (const envFile of envFiles) {
    const normalized = normalizeEnvRelativePath(envFile.relativePath);
    if (!normalized) throw new Error(`Invalid env path: ${envFile.relativePath}`);
    // Writing an empty .env for values we cannot read would start the project with blank secrets.
    if (envFile.unreadable) throw new Error(`Cannot write ${envFile.relativePath}: its stored values cannot be decrypted with the configured keys. Restore the key (ENCRYPTION_KEY, or the old one as ENCRYPTION_KEY_PREVIOUS) and deploy again.`);
    const target = resolveContainedPath(repoPath, normalized);
    if (!target) {
      throw new Error(`Env path escapes repository: ${envFile.relativePath}`);
    }
    const content = renderEnvFile(envFile.variables);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
    written.push(normalized);
  }
  return written;
}

/** Reconcile previously materialized managed files before running Compose. */
export async function writeDeploymentEnv(project: InstanceContext, repoPath: string, envFiles = listProjectEnvFiles(project.id)): Promise<string[]> {
  const journal = envInventoryPath(project.id);
  const previous = await readEnvInventory(journal);
  const desired = new Set(envFiles.map((file) => file.relativePath));
  const pending = pendingEnvRemovals(project.id);
  const removals = await planEnvRemovals(project, repoPath, desired, previous, pending);
  const save = async (files: string[]): Promise<void> => {
    await fs.mkdir(path.dirname(journal), { recursive: true });
    await fs.writeFile(journal + ".tmp", JSON.stringify(files), { mode: 0o600 });
    await fs.rename(journal + ".tmp", journal);
  };

  // Include pending writes so a restart partway through leaves enough information to retry.
  await save([...new Set([...previous, ...desired])]);
  for (const { relativePath, restore } of removals) {
    const target = resolveContainedPath(repoPath, relativePath);
    if (!target) throw new Error(`Env path escapes repository: ${relativePath}`);
    if (restore) await git("git", ["--literal-pathspecs", "restore", "--source=HEAD", "--worktree", "--", relativePath], { cwd: repoPath, timeout: 15_000 });
    else await fs.rm(target, { force: true });
  }
  const written = await writeEnvFiles(repoPath, envFiles);
  await save(written);
  if (pending.length) clearEnvRemovals(pending.map(({ id }) => id));
  return written;
}

async function matchesLegacyEnvFile(target: string, fingerprint: string | null): Promise<boolean> {
  if (!fingerprint) return false;
  const stat = await fs.lstat(target).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!stat?.isFile() || !fingerprint.startsWith(`${stat.size}:`)) return false;
  return envFileFingerprint(await fs.readFile(target, "utf8")) === fingerprint;
}
