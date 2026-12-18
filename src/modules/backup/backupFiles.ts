/* eslint-disable security/detect-non-literal-fs-filename -- paths come from Stackport's data directory and generated backup IDs. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { currentVolumeRoots } from "../deployments/compose/managedVolumes";
import type { ScheduledBackupScope } from "./scheduledSettings";

export const BACKUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const backupsDir = (): string => path.join(currentVolumeRoots().containerDataRoot, "backups");
export const restoreDir = (): string => path.join(currentVolumeRoots().containerDataRoot, "restore");
export const restorePlanExists = (): boolean => fs.existsSync(path.join(restoreDir(), "plan.json"));
export const scheduledBackupsDir = (): string => path.join(backupsDir(), "scheduled");
export const scheduledBackupName = (scope: ScheduledBackupScope, id: string): string => {
  if (!BACKUP_ID.test(id)) throw new Error("Invalid backup ID.");
  return `stackport-${scope}-${id}.spbackup`;
};
export const scheduledBackupFile = (scope: ScheduledBackupScope, id: string): string =>
  path.join(scheduledBackupsDir(), scheduledBackupName(scope, id));
/** A project's own scheduled archive. It is a project archive, the same kind a full archive carries for each project. */
export const projectBackupName = (projectId: number, id: string): string => {
  if (!BACKUP_ID.test(id) || !Number.isSafeInteger(projectId) || projectId <= 0) throw new Error("Invalid backup ID.");
  return `stackport-project-${projectId}-${id}.spbackup`;
};
export const projectBackupFile = (projectId: number, id: string): string =>
  path.join(scheduledBackupsDir(), projectBackupName(projectId, id));

export async function sha256Backup(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const bytes of fs.createReadStream(file, { signal })) hash.update(bytes as Buffer);
  return hash.digest("hex");
}

const reserve = 1024n ** 3n;
function assertSpace({ bavail, bsize }: fs.BigIntStatsFs, estimatedBytes: number): void {
  if (bavail * bsize < reserve + BigInt(Math.ceil(estimatedBytes))) {
    throw new Error("There is not enough free space on the backup filesystem to create this archive.");
  }
}

export async function ensureBackupSpace(dir: string, estimatedBytes = 0): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  assertSpace(await fs.promises.statfs(dir, { bigint: true }), estimatedBytes);
}

export function ensureBackupSpaceSync(dir: string, estimatedBytes: number): void {
  assertSpace(fs.statfsSync(dir, { bigint: true }), estimatedBytes);
}

/** Check before the next batch of writes, with room for that batch and buffered output. */
export function backupWriteGuard(dir: string): (bytes: number) => void {
  const batch = 4 * 1024 * 1024;
  let remaining = 0;
  return (bytes) => {
    if (bytes > remaining) {
      const allowance = Math.max(batch, bytes);
      ensureBackupSpaceSync(dir, allowance + batch);
      remaining = allowance;
    }
    remaining -= bytes;
  };
}
