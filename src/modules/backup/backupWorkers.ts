import { Worker } from "node:worker_threads";
import { RestoreRefused, type Finding } from "./restore";
import type { BackupManifest } from "./manifest";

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
