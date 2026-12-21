import { Worker } from "node:worker_threads";
import { fork } from "node:child_process";
import { RestoreRefused, type Finding } from "./restore";
import type { BackupManifest } from "./manifest";
import type { FullManifest } from "./fullBackup";
import type { ProjectManifest } from "./projectArchive";
import type { VolumeRoots } from "../deployments/compose/managedVolumes";
import type { MountedVolume } from "./volumeEngine";

/** How one project's data is copied. */
export type ProjectCopy = "stopped" | "verified" | "live" | "snapshot";

export type ProjectBackupPart = Pick<ProjectManifest, "digest" | "hostnames" | "onlineCopy" | "onlineChangesAccepted" | "snapshotCopy" | "snapshotPausedMs"> & {
  content: Pick<ProjectManifest["content"], "volumes">;
};

export type FullBackupWork =
  | { kind: "instance"; file: string; passphrase: string; database: string; guard: boolean; scriptsDir: string; deployRoot: string }
  | { kind: "project"; file: string; passphrase: string; database: string; guard: boolean; projectId: number; image: string; operation: string; mountedVolumes: MountedVolume[];
      /** `stopped`: the project is not running. `verified`/`live`: copy while it runs. `snapshot`: pause `freezeIds` only for the last catch-up copy. */
      copy: ProjectCopy; freezeIds?: string[]; roots: VolumeRoots; deployRoot: string }
  | { kind: "seal"; file: string; passphrase: string; guard: boolean; dir: string; instancePath: string; manifest: FullManifest };

function runWorker<T>(entry: string, workerData: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const execArgv = entry.endsWith(".ts") ? ["--require", require.resolve("tsx/cjs")] : [];
    const worker = new Worker(entry, { workerData, execArgv });
    let result: T;
    worker.once("message", (message: T) => { result = message; });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0) resolve(result);
      else reject(new Error("The backup worker stopped before completing."));
    });
  });
}

export function fullBackupInWorker(work: FullBackupWork, signal: AbortSignal): Promise<ProjectBackupPart | null> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const entry = require.resolve("./fullBackupWorker");
    const execArgv = entry.endsWith(".ts") ? ["--require", require.resolve("tsx/cjs")] : [];
    const ownProcessGroup = process.platform !== "win32";
    const child = fork(entry, [], { execArgv, detached: ownProcessGroup, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let answer: { result: ProjectBackupPart | null } | { error: string } | undefined;
    let failure: Error | undefined;
    const cancel = () => {
      // Stop the worker's Docker CLI children as well. The daemon-side helpers are reaped separately.
      if (ownProcessGroup && child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); return; }
        catch { /* The group may have exited while cancellation was being handled. */ }
      }
      child.kill("SIGKILL");
    };
    signal.addEventListener("abort", cancel, { once: true });
    child.once("message", (message) => { answer = message as typeof answer; });
    child.on("error", (error) => { failure = error; });
    child.once("close", (code) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) reject(signal.reason);
      else if (failure) reject(failure);
      else if (answer && "error" in answer) reject(new Error(answer.error));
      else if (code === 0 && answer) resolve(answer.result);
      else reject(new Error("The full backup worker stopped before completing."));
    });
    child.send(work, (error) => { if (error) { failure = error; cancel(); } });
  });
}

export function exportInWorker(file: string, passphrase: string): Promise<void> {
  return runWorker(require.resolve("./scheduledExportWorker"), { file, passphrase });
}

type Verification = { manifest: BackupManifest; findings: Finding[] } | { refused: Finding[] };

export async function verifyInWorker(file: string, passphrase: string, scratchRoot: string): Promise<{ manifest: BackupManifest; findings: Finding[] }> {
  const result = await runWorker<Verification | undefined>(require.resolve("./verifyWorker"), { file, passphrase, scratchRoot });
  if (!result) throw new Error("The backup worker returned no verification result.");
  if ("refused" in result) throw new RestoreRefused(result.refused);
  return result;
}
