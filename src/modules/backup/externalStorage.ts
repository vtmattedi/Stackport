import type Database from "better-sqlite3";
import { downloadB2Backup, listB2Backups, testB2, uploadBackupToB2 } from "./backblaze";
import { b2Credentials, currentB2Target, parseBackupDestination, ScheduledBackupError } from "./scheduledSettings";
import type { ExternalBackupStorage } from "./storageProvider";

export const BACKUP_PROVIDER = "backblaze-b2";

export function automaticBackupDestination(db: Database.Database): { provider: string; label: string; prefix: string; identity: string; legacyRegion?: string } | null {
  const settings = currentB2Target(db);
  return settings ? { provider: BACKUP_PROVIDER, label: settings.bucket, prefix: settings.prefix,
    identity: JSON.stringify([settings.region, settings.bucket, settings.prefix]), legacyRegion: settings.region } : null;
}

export function externalBackupStorage(db: Database.Database, provider: string, options?: {
  automatic?: boolean;
  upload?: typeof uploadBackupToB2;
  destination?: ReturnType<typeof parseBackupDestination>;
  expectedRevision?: unknown;
}): ExternalBackupStorage {
  if (provider !== BACKUP_PROVIDER) throw new ScheduledBackupError(404, "Unknown backup provider.");
  if (options?.automatic && !currentB2Target(db)) throw new ScheduledBackupError(409, "Automatic offsite upload is disabled.");
  const settings = b2Credentials(db, options?.destination, options?.expectedRevision);
  return {
    list: (cursor) => listB2Backups(settings, cursor),
    download: (key, signal) => downloadB2Backup(settings, key, signal),
    upload: (archive, signal) => (options?.upload ?? uploadBackupToB2)(settings, archive, signal),
    test: () => testB2(settings),
  };
}

const testsInFlight = new Set<string>();

export async function testExternalBackupStorage(db: Database.Database, provider: string, input?: unknown): Promise<"list" | "list-and-write"> {
  if (testsInFlight.has(provider)) throw new ScheduledBackupError(409, "A connection test is already running for this provider.");
  if (provider !== BACKUP_PROVIDER) throw new ScheduledBackupError(404, "Unknown backup provider.");
  const destination = input === undefined ? undefined : parseBackupDestination(input);
  const storage = externalBackupStorage(db, provider, { destination });
  const testWrite = destination?.enabled ?? (automaticBackupDestination(db)?.provider === provider);
  testsInFlight.add(provider);
  try {
    if (testWrite) { await storage.test(); return "list-and-write"; }
    await storage.list();
    return "list";
  } finally { testsInFlight.delete(provider); }
}
