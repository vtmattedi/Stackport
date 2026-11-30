import type Database from "better-sqlite3";
import { downloadB2Backup, listB2Backups, testB2, uploadBackupToB2 } from "./backblaze";
import { b2Credentials, currentB2Target, ScheduledBackupError } from "./scheduledSettings";
import type { ExternalBackupStorage } from "./storageProvider";

export const BACKUP_PROVIDER = "backblaze-b2";

export function automaticBackupDestination(db: Database.Database): { provider: string; label: string; prefix: string; identity: string; legacyRegion?: string } | null {
  const settings = currentB2Target(db);
  return settings ? { provider: BACKUP_PROVIDER, label: settings.bucket, prefix: settings.prefix,
    identity: JSON.stringify([settings.region, settings.bucket, settings.prefix]), legacyRegion: settings.region } : null;
}

export function externalBackupStorage(db: Database.Database, provider: string, options?: { automatic?: boolean; upload?: typeof uploadBackupToB2 }): ExternalBackupStorage {
  if (provider !== BACKUP_PROVIDER) throw new ScheduledBackupError(404, "Unknown backup provider.");
  if (options?.automatic && !currentB2Target(db)) throw new ScheduledBackupError(409, "Automatic offsite upload is disabled.");
  const settings = b2Credentials(db);
  return {
    list: (cursor) => listB2Backups(settings, cursor),
    download: (key, signal) => downloadB2Backup(settings, key, signal),
    upload: (archive, signal) => (options?.upload ?? uploadBackupToB2)(settings, archive, signal),
    test: () => testB2(settings),
  };
}

const testsInFlight = new Set<string>();

export async function testExternalBackupStorage(db: Database.Database, provider: string): Promise<void> {
  if (testsInFlight.has(provider)) throw new ScheduledBackupError(409, "A connection test is already running for this provider.");
  const storage = externalBackupStorage(db, provider);
  testsInFlight.add(provider);
  try {
    if (automaticBackupDestination(db)?.provider === provider) await storage.test();
    else await storage.list();
  } finally { testsInFlight.delete(provider); }
}
