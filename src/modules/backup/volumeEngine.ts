/* eslint-disable security/detect-non-literal-fs-filename -- paths are Stackport's own staging files and directories it created. */
import crypto from "crypto";
import { spawn } from "child_process";
import fs from "fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { currentImage } from "../maintenance/selfUpdate";
import path from "path";
import { currentVolumeRoots } from "../deployments/compose/managedVolumes";

/**
 * Reads and writes a project's data as a privileged helper does.
 *
 * Stackport runs as an unprivileged user, but a database's data directory belongs to the database's own user with a restrictive mode. A short-lived container
 * running as root from Stackport's own image (so nothing is pulled and nothing else is trusted) tars the data with owners and modes intact, untars it on the
 * other side, and lists it for verification. The same engine reads a Docker named volume and a managed bind directory: both are just a path inside the helper.
 */

export type VolumeSource =
  /** A directory on the Docker host (what the daemon sees). */
  | { kind: "bind"; hostPath: string }
  | { kind: "named"; name: string };

export interface VolumeEngine {
  /** Running containers of a Compose project: a project in use must not be copied. */
  runningContainers(composeProject: string): Promise<string[]>;
  /** The named volumes Compose created for a project, with the volume key as the Compose file names it. */
  namedVolumes(composeProject: string): Promise<{ name: string; key: string }[]>;
  volumeExists(name: string): Promise<boolean>;
  /** Writes a tar of the volume's contents to `file`. */
  exportTar(source: VolumeSource, file: string, checkWrite?: (bytes: number) => void, options?: { strict?: boolean }): Promise<{ size: number; sha256: string }>;
  /** Creates the volume (or directory) if needed and unpacks `file` into it. */
  importTar(source: VolumeSource, file: string, labels?: Record<string, string>): Promise<void>;
  /** A digest of what is in the volume: every file's content hash, mode, owner and size, directories, links. Not times. */
  treeDigest(source: VolumeSource): Promise<string>;
  /** Extract and digest a tar on the backup filesystem for an online copy. */
  stagedTreeDigest?(source: Extract<VolumeSource, { kind: "bind" }>, file: string, checkWrite: (bytes: number) => void): Promise<string>;
  /** Removes what an import created. Idempotent. */
  remove(source: VolumeSource): Promise<void>;
  /** A point-in-time copy of several volumes at once without stopping anything (see `DockerVolumeEngine.snapshotTars`). */
  snapshotTars?(items: { source: VolumeSource; file: string }[], scratch: { container: string; host: string }, hooks: SnapshotHooks, checkWrite?: (bytes: number) => void): Promise<SnapshotResult>;
}

/** What a snapshot does to the project around its short catch-up copy: pause its containers, then resume them. */
export interface SnapshotHooks { freeze(): Promise<void>; thaw(): Promise<void>; /** The longest the project may stay paused. */ maxFreezeMs: number }
/** The tree digest of each tar, in the order of the items, and how long the project was paused. */
export interface SnapshotResult { trees: string[]; pausedMs: number }

/** A Docker volume mounted into one of a project's containers, with the Compose service and the path it is mounted at. */
export interface MountedVolume { name: string; service: string; destination: string }

/** Thrown when the catch-up copy did not finish while the project was paused. The project was resumed and nothing was archived. */
export class SnapshotTimeout extends Error {}

export interface FullBackupVolumeEngine extends VolumeEngine {
  runningContainerIds(composeProject: string): Promise<string[]>;
  stopContainers(ids: string[], signal?: AbortSignal): Promise<void>;
  startContainers(ids: string[]): Promise<void>;
  /** Every Docker volume mounted into the project's containers, running or not, Compose-labeled or anonymous. */
  mountedVolumes(composeProject: string): Promise<MountedVolume[]>;
  /** Running containers of the project that are not already paused: what a snapshot pauses. */
  unpausedContainerIds?(composeProject: string): Promise<string[]>;
  pauseContainers?(ids: string[]): Promise<void>;
  /** Resumes those of `ids` that are paused; the rest are left alone. */
  unpauseContainers?(ids: string[]): Promise<void>;
  /** Runs `command` with `sh -c` in the running container of one Compose service and writes its standard output to `file`. */
  dumpToFile?(composeProject: string, service: string, command: string, file: string, checkWrite?: (bytes: number) => void): Promise<{ size: number }>;
}

/** Prints one NUL-separated record per entry, then each file's SHA-256, both sorted in the C locale: the same tree gives the same bytes on any host. */
const TREE_SCRIPT = [
  "cd /v",
  "export LC_ALL=C",
  // One group, sorted as a whole: a pipe binds to a single command, and the digest must not depend on directory read order. Sockets are not carried (tar skips them).
  "{ find . -mindepth 1 -type d -printf 'd %m %U:%G %p\\0'; find . -mindepth 1 -type f -printf 'f %m %U:%G %s %p\\0'; find . -mindepth 1 -type l -printf 'l %U:%G %p -> %l\\0'; find . -mindepth 1 ! -type d ! -type f ! -type l ! -type s -printf 'o %y %p\\0'; } | sort -z",
  "find . -type f -print0 | sort -z | xargs -0 -r sha256sum -z",
].join("; ");

interface RunOptions { stdin?: string; stdoutFile?: string; collect?: boolean; timeoutMs?: number; checkWrite?: (bytes: number) => void; checkExtract?: (bytes: number) => void }
function run(args: string[], options: RunOptions = {}): Promise<{ stdout: Buffer; size: number; sha256: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
    const hash = crypto.createHash("sha256");
    const out = options.stdoutFile ? fs.createWriteStream(options.stdoutFile, { mode: 0o600 }) : null;
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let inputError: Error | undefined;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeoutMs ?? 30_000);
    if (options.stdin) {
      // The helper may exit before it has read everything (a bad mount, a missing image): its exit code and stderr say why, so a closed pipe is not a crash.
      child.stdin!.on("error", () => { /* reported through the exit code */ });
      const input = fs.createReadStream(options.stdin);
      const failInput = (error: Error) => {
        inputError = error;
        input.destroy();
        child.kill("SIGKILL");
      };
      input.on("error", failInput);
      if (options.checkExtract) {
        const guard = new Transform({ transform(part: Buffer, _encoding, callback) {
          try { options.checkExtract?.(part.length); callback(null, part); }
          catch (error) { callback(error as Error); }
        } });
        guard.on("error", failInput);
        input.pipe(guard).pipe(child.stdin!);
      } else input.pipe(child.stdin!);
    }
    child.stdout!.on("data", (part: Buffer) => {
      hash.update(part);
      size += part.length;
      if (!out && options.collect !== false) chunks.push(part);
    });
    // Piped, so a disk slower than the helper slows the helper down instead of filling this process's memory with the difference.
    const written = out ? pipeline(child.stdout!, new Transform({
      transform(part: Buffer, _encoding, callback) {
        try { options.checkWrite?.(part.length); callback(null, part); }
        catch (error) { callback(error as Error); }
      },
    }), out).catch((error: Error) => { child.kill("SIGKILL"); return error; }) : null;
    child.stderr!.on("data", (part: Buffer) => { if (stderr.length < 4000) stderr += part.toString("utf8"); });
    child.on("error", (error) => { clearTimeout(timer); out?.destroy(); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      void Promise.resolve(written).then((writeError) => {
        if (inputError) { reject(inputError); return; }
        if (writeError) { reject(writeError); return; }
        if (timedOut) { reject(new Error(`docker ${args[0]} timed out`)); return; }
        if (code === 0) resolve({ stdout: Buffer.concat(chunks), size, sha256: hash.digest("hex") });
        else reject(new Error(`docker ${args.slice(0, 2).join(" ")} failed (${String(code)}): ${stderr.trim().slice(0, 500)}`));
      });
    });
  });
}

const SCOPE_LABEL = "com.stackport.backup-helper.installation";
const OPERATION_LABEL = "com.stackport.backup-helper.operation";
const NAME_PREFIX = "stackport-backup-helper-";
const scope = (): string => crypto.createHash("sha256").update(currentVolumeRoots().hostDataRoot).digest("hex").slice(0, 24);

async function removeHelper(name: string): Promise<void> {
  try { await run(["rm", "--force", "--", name], { timeoutMs: 8_000 }); }
  catch (error) {
    if (!(error instanceof Error) || !/No such container/i.test(error.message)) throw error;
  }
}

/** With an operation only remove its helpers. At boot no work has started for this installation. */
export async function reconcileBackupHelpers(operation?: string): Promise<void> {
  const filters = ["--filter", `label=${SCOPE_LABEL}=${scope()}`, "--filter", `name=${NAME_PREFIX}`];
  if (operation) filters.push("--filter", `label=${OPERATION_LABEL}=${operation}`);
  const { stdout } = await run(["ps", "--all", ...filters, "--format", "{{.Names}}"], { timeoutMs: 8_000 });
  const names = stdout.toString("utf8").split(/\s+/).filter((name) => /^stackport-backup-helper-[0-9a-f-]{36}$/.test(name));
  const results = await Promise.allSettled(names.map(removeHelper));
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length) throw new Error(`Docker could not remove ${failed.length} owned backup helper(s).`);
}

function mountArgs(source: VolumeSource, readOnly: boolean, target = "/v"): string[] {
  const src = source.kind === "named" ? source.name : source.hostPath;
  // --mount is a comma-separated list: a comma or quote in a path would change what is mounted (and the helper runs as root).
  if (/[",\n\r]/.test(src)) throw new Error(`The path ${JSON.stringify(src)} cannot be given to the helper container (it contains a comma or a quote).`);
  return ["--mount", `type=${source.kind === "named" ? "volume" : "bind"},src=${src},dst=${target}${readOnly ? ",readonly" : ""}`];
}

/** One level of a GNU tar incremental chain: `/w/snar` records what was copied, so the next level holds only what changed since (and what was deleted). */
const SNAPSHOT_LEVEL = ["tar", "-C", "/v", "--numeric-owner", "--no-check-device", "--listed-incremental=/w/snar", "-cf", "-", ".", ";", "rc=$?;", "[", "$rc", "-le", "1", "]"];
/** Replays the levels in order into `/v/tree` (deletions included), drops them, and writes a plain tar of the result. */
const SNAPSHOT_ASSEMBLE = [
  "set -e;", "mkdir /v/tree;",
  "for level in /v/level-*.tar; do tar -C /v/tree --numeric-owner --same-owner -p --incremental -xf \"$level\"; rm -f \"$level\"; done;",
  "rm -f /v/snar;", "tar -C /v/tree --numeric-owner -cf - .",
];

export class DockerVolumeEngine implements FullBackupVolumeEngine {
  constructor(readonly image: string, readonly operation: string = crypto.randomUUID(), private readonly helperTimeoutMs?: number) {}

  /** The engine for this installation, or null when Docker cannot be reached (callers then fall back to what they can read themselves). */
  static async create(env: NodeJS.ProcessEnv = process.env): Promise<DockerVolumeEngine | null> {
    try {
      await run(["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
      const image = env["STACKPORT_HELPER_IMAGE"] || (await currentImage());
      return new DockerVolumeEngine(image);
    } catch {
      return null;
    }
  }

  private async helper(source: VolumeSource, readOnly: boolean, command: string[], options: RunOptions & { work?: string } = {}, strictPipes = false): Promise<Awaited<ReturnType<typeof run>>> {
    const name = NAME_PREFIX + crypto.randomUUID();
    // --user 0: the point of the helper. No network, no capabilities beyond what tar needs to restore owners.
    const args = ["create", "--pull=never", "--name", name, "--label", `${SCOPE_LABEL}=${scope()}`, "--label", `${OPERATION_LABEL}=${this.operation}`,
      "--user", "0", "--network", "none", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER", "--cap-add", "DAC_READ_SEARCH",
      ...(options.stdin ? ["-i"] : []), ...mountArgs(source, readOnly), ...(options.work ? mountArgs({ kind: "bind", hostPath: options.work }, false, "/w") : []), "--entrypoint", strictPipes ? "bash" : "sh", this.image,
      ...(strictPipes ? ["-e", "-o", "pipefail"] : []), "-c", command.join(" ")];
    let failure: unknown;
    try {
      await run(args, { timeoutMs: 15_000 });
      return await run(["start", "--attach", ...(options.stdin ? ["--interactive"] : []), name],
        { timeoutMs: this.helperTimeoutMs ?? 6 * 60 * 60 * 1000, ...options });
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try { await removeHelper(name); }
      catch (error) {
        if (!failure) throw error;
        throw new AggregateError([failure, error], `${String(failure)}. Could not remove the Docker backup helper: ${String(error)}`);
      }
    }
  }

  async runningContainers(composeProject: string): Promise<string[]> {
    const { stdout } = await run(["ps", "--filter", `label=com.docker.compose.project=${composeProject}`, "--format", "{{.Names}}"]);
    return stdout.toString("utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  }

  async runningContainerIds(composeProject: string): Promise<string[]> {
    return this.containerIds(composeProject, []);
  }

  private async containerIds(composeProject: string, flags: string[]): Promise<string[]> {
    const { stdout } = await run(["ps", ...flags, "--no-trunc", "--filter", `label=com.docker.compose.project=${composeProject}`, "--format", "{{.ID}}"]);
    return stdout.toString("utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  }

  async stopContainers(ids: string[], signal?: AbortSignal): Promise<void> {
    if (!ids.length) return;
    signal?.throwIfAborted();
    const { stdout } = await run(["inspect", "--type", "container", "--format",
      "{{if .HostConfig.AutoRemove}}{{println .Id}}{{end}}", ...ids]);
    if (stdout.toString("utf8").trim()) throw new Error("A running project container would be removed on stop. Wait for it to finish before backing up.");
    signal?.throwIfAborted();
    await run(["stop", "--", ...ids], { timeoutMs: 120_000 });
  }

  async startContainers(ids: string[]): Promise<void> {
    if (ids.length) await run(["start", "--", ...ids], { timeoutMs: 120_000 });
  }

  async mountedVolumes(composeProject: string): Promise<MountedVolume[]> {
    const ids = await this.containerIds(composeProject, ["--all"]);
    if (!ids.length) return [];
    const { stdout } = await run(["inspect", "--type", "container", "--format",
      '{{range .Mounts}}{{if eq .Type "volume"}}{{index $.Config.Labels "com.docker.compose.service"}}\t{{.Name}}\t{{.Destination}}{{println}}{{end}}{{end}}', ...ids]);
    const seen = new Map<string, MountedVolume>();
    for (const line of stdout.toString("utf8").split("\n")) {
      const [service, name, destination] = line.split("\t");
      if (name && !seen.has(name)) seen.set(name, { name, service: service ?? "", destination: destination ?? "" });
    }
    return [...seen.values()];
  }

  async unpausedContainerIds(composeProject: string): Promise<string[]> {
    const ids = await this.runningContainerIds(composeProject);
    return (await this.pausedState(ids)).filter(([, paused]) => !paused).map(([id]) => id);
  }

  /** `docker ps` lists paused containers as running: only inspect tells them apart. */
  private async pausedState(ids: string[]): Promise<[string, boolean][]> {
    if (!ids.length) return [];
    const { stdout } = await run(["inspect", "--type", "container", "--format", "{{.Id}} {{.State.Paused}}", ...ids]);
    return stdout.toString("utf8").split("\n").filter(Boolean).map((line) => { const [id, paused] = line.trim().split(" "); return [id, paused === "true"]; });
  }

  async pauseContainers(ids: string[]): Promise<void> {
    if (ids.length) await run(["pause", "--", ...ids], { timeoutMs: 30_000 });
  }

  async unpauseContainers(ids: string[]): Promise<void> {
    // A container removed meanwhile is nothing to resume.
    const existing = ids.length ? (await run(["ps", "--all", "--no-trunc", "--format", "{{.ID}}"])).stdout.toString("utf8").split("\n").map((id) => id.trim()) : [];
    const paused = (await this.pausedState(ids.filter((id) => existing.includes(id)))).filter(([, state]) => state).map(([id]) => id);
    if (paused.length) await run(["unpause", "--", ...paused], { timeoutMs: 30_000 });
  }

  async dumpToFile(composeProject: string, service: string, command: string, file: string, checkWrite?: (bytes: number) => void): Promise<{ size: number }> {
    const { stdout } = await run(["ps", "--no-trunc", "--filter", `label=com.docker.compose.project=${composeProject}`,
      "--filter", `label=com.docker.compose.service=${service}`, "--format", "{{.ID}}"]);
    const id = stdout.toString("utf8").split("\n").map((line) => line.trim()).find(Boolean);
    if (!id) throw new Error(`The service ${service} is not running, so its dump command could not run.`);
    // The command is the project owner's own setting and runs inside their container, as the container's user, like `docker compose exec` would.
    const result = await run(["exec", id, "sh", "-c", command], { stdoutFile: file, checkWrite, timeoutMs: this.helperTimeoutMs ?? 6 * 60 * 60 * 1000 });
    return { size: result.size };
  }

  async namedVolumes(composeProject: string): Promise<{ name: string; key: string }[]> {
    const { stdout } = await run(["volume", "ls", "--filter", `label=com.docker.compose.project=${composeProject}`, "--format", '{{.Name}}\t{{.Label "com.docker.compose.volume"}}']);
    return stdout.toString("utf8").split("\n").filter(Boolean).map((line) => { const [name, key] = line.split("\t"); return { name, key: key ?? "" }; });
  }

  async volumeExists(name: string): Promise<boolean> {
    try { await run(["volume", "inspect", name]); return true; } catch { return false; }
  }

  async exportTar(source: VolumeSource, file: string, checkWrite?: (bytes: number) => void, options?: { strict?: boolean }): Promise<{ size: number; sha256: string }> {
    const command = ["tar", "-C", "/v", "--numeric-owner", "-cf", "-", "."];
    // GNU tar can emit a readable, zero-padded archive and exit 1 when a file shrinks.
    if (!options?.strict) command.push(";", "rc=$?;", "[", "$rc", "-le", "1", "]");
    const result = await this.helper(source, true, command, { stdoutFile: file, checkWrite });
    return { size: result.size, sha256: result.sha256 };
  }

  async importTar(source: VolumeSource, file: string, labels: Record<string, string> = {}): Promise<void> {
    if (source.kind === "named") {
      await run(["volume", "create", ...Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]), source.name]);
    }
    await this.helper(source, false, ["tar", "-C", "/v", "--numeric-owner", "--same-owner", "-p", "-xf", "-"], { stdin: file, collect: false });
  }

  async treeDigest(source: VolumeSource): Promise<string> {
    const result = await this.helper(source, true, [TREE_SCRIPT], { collect: false }, true);
    return result.sha256;
  }

  async stagedTreeDigest(source: Extract<VolumeSource, { kind: "bind" }>, file: string, checkWrite: (bytes: number) => void): Promise<string> {
    const result = await this.helper(source, false, ["trap 'find /v -mindepth 1 -delete || :' EXIT;", "tar -C /v --numeric-owner --same-owner -p -xf -;", TREE_SCRIPT],
      { stdin: file, checkExtract: checkWrite, collect: false }, true);
    return result.sha256;
  }

  /**
   * A point-in-time copy of several volumes without stopping the project. Each volume is copied twice while the project runs (a full copy, then what changed
   * during it), with GNU tar's incremental snapshot recording what was copied. Then `hooks.freeze` pauses the project's containers, a last level copies only
   * what changed since, and `hooks.thaw` resumes them, so the pause lasts as long as that small last copy. Replaying the levels gives every volume exactly as it
   * was while the containers were paused: one crash-consistent moment across all of them, like a filesystem snapshot.
   *
   * Each item's levels are kept in `scratch/<index>`; its final tar is written to the item's `file`, and the digest returned is the tree of what that tar holds.
   */
  async snapshotTars(items: { source: VolumeSource; file: string }[], scratch: { container: string; host: string }, hooks: SnapshotHooks, checkWrite?: (bytes: number) => void): Promise<SnapshotResult> {
    const dirs = items.map((_, index) => ({ container: path.join(scratch.container, String(index)), host: path.posix.join(scratch.host, String(index)) }));
    for (const dir of dirs) fs.mkdirSync(dir.container, { recursive: true, mode: 0o700 });
    const level = (index: number, n: number, timeoutMs?: number) => this.helper(items[index].source, true, SNAPSHOT_LEVEL,
      { work: dirs[index].host, stdoutFile: path.join(dirs[index].container, `level-${n}.tar`), checkWrite, collect: false, ...(timeoutMs ? { timeoutMs } : {}) });
    for (let n = 0; n < 2; n += 1) for (const index of items.keys()) await level(index, n);
    let pausedMs = 0;
    const started = Date.now();
    try {
      await hooks.freeze();
      const deadline = Date.now() + hooks.maxFreezeMs;
      for (const index of items.keys()) {
        const left = deadline - Date.now();
        if (left <= 0) throw new SnapshotTimeout("timed out");
        try { await level(index, 2, left); }
        catch (error) { throw Date.now() >= deadline ? new SnapshotTimeout(String(error)) : error; }
      }
    } finally {
      await hooks.thaw();
      pausedMs = Date.now() - started;
    }
    const trees: string[] = [];
    for (const [index, item] of items.entries()) {
      const tree: VolumeSource = { kind: "bind", hostPath: path.posix.join(dirs[index].host, "tree") };
      try {
        await this.helper({ kind: "bind", hostPath: dirs[index].host }, false, SNAPSHOT_ASSEMBLE, { stdoutFile: item.file, checkWrite, collect: false });
        trees.push(await this.treeDigest(tree));
      } finally { await this.remove(tree); }
    }
    return { trees, pausedMs };
  }

  async remove(source: VolumeSource): Promise<void> {
    if (source.kind === "named") {
      try { await run(["volume", "rm", "-f", source.name]); } catch { /* already gone */ }
      return;
    }
    // A managed directory is owned by whoever wrote into it: empty and remove it as root.
    try { await this.helper({ kind: "bind", hostPath: source.hostPath }, false, ["find", "/v", "-mindepth", "1", "-delete"]); } catch { /* best effort */ }
    try { await this.helper({ kind: "bind", hostPath: parentOf(source.hostPath) }, false, ["rmdir", `/v/${baseOf(source.hostPath)}`]); } catch { /* already gone */ }
  }

}

function parentOf(p: string): string { return p.replace(/[\\/][^\\/]+[\\/]?$/, "") || "/"; }
function baseOf(p: string): string { return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? ""; }
