import * as fs from "fs/promises";
import * as path from "path";
import { loadYamlDoc } from "./yaml";
import { checkFileReference, findFileReferences, formatPolicyViolation, resolveReferencedPath, type PolicyViolation } from "./policy";

const MAX_DEPTH = 10;

/** Checks every file reference (env_file, include, extends, Dockerfile) in the Compose file
 *  and in the files it includes or extends, which are followed only while they stay inside
 *  the project folder. A file that cannot be read or parsed is left for Compose to report. */
export async function checkComposeFileReferences(projectDir: string, composeFile: string): Promise<PolicyViolation[]> {
  return (await scanComposeFileReferences(projectDir, composeFile)).violations;
}

export async function scanComposeFileReferences(projectDir: string, composeFile: string): Promise<{
  violations: PolicyViolation[];
  inputFiles: Set<string>;
  absoluteEnvFiles: Set<string>;
  hasAbsoluteComposeReference: boolean;
}> {
  const violations = new Map<string, PolicyViolation>();
  const seen = new Set<string>();
  const entry = path.resolve(projectDir, composeFile);
  const queue = [{ file: entry, baseDir: projectDir, depth: 0 }];
  const inputFiles = new Set([entry, path.join(projectDir, ".env")]);
  const absoluteEnvFiles = new Set<string>();
  let hasAbsoluteComposeReference = false;

  for (let next = queue.shift(); next; next = queue.shift()) {
    const key = JSON.stringify([next.file, next.baseDir]);
    if (seen.has(key) || next.depth > MAX_DEPTH) continue;
    seen.add(key);

    let doc: unknown;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- paths are inside a project's checkout: its directory plus a Compose file name picked from the files found there; any path a project supplies goes through resolveContainedPath first.
    try { doc = loadYamlDoc(await fs.readFile(next.file, "utf8")); } catch { continue; }

    const { baseDir } = next;
    for (const ref of findFileReferences(doc)) {
      const violation = checkFileReference(ref, baseDir, projectDir);
      if (violation) { violations.set(formatPolicyViolation(violation), violation); continue; }
      if (ref.kind === "dockerfile") continue;
      const target = resolveReferencedPath(ref, baseDir);
      if (!target) continue;
      const absolute = path.isAbsolute(ref.path);
      if (ref.kind === "env_file" || ref.kind === "include-env_file") {
        inputFiles.add(target);
        if (absolute) absoluteEnvFiles.add(target);
        continue;
      }
      hasAbsoluteComposeReference ||= absolute;
      if (ref.kind === "include-project-directory") {
        inputFiles.add(path.join(target, ".env"));
        continue;
      }
      inputFiles.add(target);
      let childDir = baseDir;
      if (ref.kind === "include") {
        const override = ref.includeProjectDirectory;
        const dir = override !== undefined ? { kind: "include-project-directory" as const, path: override } : null;
        if (dir && checkFileReference(dir, baseDir, projectDir)) continue;
        childDir = dir ? path.resolve(baseDir, dir.path) : path.dirname(target);
        inputFiles.add(path.join(childDir, ".env"));
      }
      queue.push({ file: target, baseDir: childDir, depth: next.depth + 1 });
    }
  }
  return { violations: [...violations.values()], inputFiles, absoluteEnvFiles, hasAbsoluteComposeReference };
}
