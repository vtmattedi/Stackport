import { parentPort, workerData } from "node:worker_threads";
import { RestoreRefused, verifyArchive } from "./restore";

const { file, passphrase, scratchRoot } = workerData as { file: string; passphrase: string; scratchRoot: string };
try {
  parentPort!.postMessage(verifyArchive(file, passphrase, scratchRoot));
} catch (error) {
  if (!(error instanceof RestoreRefused)) throw error;
  parentPort!.postMessage({ refused: error.findings });
}
