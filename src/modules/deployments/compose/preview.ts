/* eslint-disable security/detect-non-literal-fs-filename -- preview inputs are resolved inside the project checkout or Stackport's private temp directory. */
import * as fs from "fs/promises";
import { tmpdir } from "os";
import * as path from "path";
import type { InstanceContext } from "../../projects/types";
import { resolveContainedPath } from "../../../shared/safePath";
import { getDeploymentEnvChanges, readTrackedDeploymentEnv, writeEnvFiles } from "../env";
import type { ComposeResolution } from "./policy";
import type { scanComposeFileReferences } from "./references";

type ComposeInputs = Awaited<ReturnType<typeof scanComposeFileReferences>>;

/** Stage the files Compose reads for config so service env files and interpolation
 *  see pending writes and removals without changing any active checkout files. */
export async function resolveComposePreview(
  project: InstanceContext,
  repoPath: string,
  inputs: ComposeInputs,
  resolve: (directory: string) => Promise<ComposeResolution>,
  replacement?: { fileName: string; content: string },
): Promise<{ resolution: ComposeResolution; previewDir?: string; previewUnavailable?: boolean }> {
  const { files, removals } = await getDeploymentEnvChanges(project, repoPath);
  if (!replacement && files.length === 0 && removals.length === 0) return { resolution: await resolve(repoPath) };
  if (inputs.violations.length) {
    return { resolution: { ok: false, reason: "Fix the Compose file references before resolving the saved environment." } };
  }
  const changed = new Set([...files, ...removals].map(({ relativePath }) => path.resolve(repoPath, relativePath)));
  if (replacement && changed.has(path.resolve(repoPath, replacement.fileName))) {
    return { resolution: { ok: false, reason: "A managed environment file overlaps the selected Compose file." } };
  }
  if (inputs.hasAbsoluteComposeReference || [...inputs.absoluteEnvFiles].some((input) => changed.has(input))) {
    return {
      resolution: { ok: false, reason: "An absolute Compose reference would bypass the saved env files during preview." },
      previewUnavailable: true,
    };
  }

  const previewDir = await fs.mkdtemp(path.join(tmpdir(), "stackport-compose-preview-"));
  try {
    for (const input of inputs.inputFiles) {
      if (changed.has(input)) continue;
      const relative = path.relative(repoPath, input);
      const source = resolveContainedPath(repoPath, relative);
      if (!source) throw new Error(`Compose input escapes repository: ${relative}`);
      const stat = await fs.stat(source).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
        throw err;
      });
      if (!stat?.isFile()) continue;
      const target = path.join(previewDir, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(source, target);
    }
    for (const { relativePath, restore } of removals) {
      if (!restore) continue;
      const target = path.join(previewDir, relativePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, await readTrackedDeploymentEnv(repoPath, relativePath), { mode: 0o600 });
    }
    for (const { relativePath } of files) {
      if (!resolveContainedPath(repoPath, relativePath)) throw new Error(`Env path escapes repository: ${relativePath}`);
    }
    await writeEnvFiles(previewDir, files);
    if (replacement) {
      const target = resolveContainedPath(previewDir, replacement.fileName);
      if (!target) throw new Error("Compose file escapes the preview directory.");
      await fs.writeFile(target, replacement.content, { mode: 0o600 });
    }
    const resolution = await resolve(previewDir);
    if (!resolution.ok) resolution.reason = resolution.reason.replaceAll(previewDir, repoPath);
    return { resolution, previewDir };
  } catch (err) {
    return { resolution: { ok: false, reason: err instanceof Error ? err.message : "Could not stage the saved env files." } };
  } finally {
    await fs.rm(previewDir, { recursive: true, force: true });
  }
}
