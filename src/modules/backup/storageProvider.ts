import type { Readable } from "node:stream";

export class StorageProviderError extends Error {
  constructor(message: string, readonly retryable = false) { super(message); }
}

export interface BackupUpload { file: string; key: string; size: number; sha256: string }
export interface ExternalBackupListing { objects: { key: string; size: number; modifiedAt: string | null }[]; cursor: string | null }
export interface ExternalBackupDownload { stream: Readable; size: number | null; name: string; close(): void }

export interface ExternalBackupStorage {
  list(cursor?: string): Promise<ExternalBackupListing>;
  download(key: string, signal: AbortSignal): Promise<ExternalBackupDownload>;
  upload(archive: BackupUpload, signal: AbortSignal): Promise<void>;
  test(): Promise<void>;
}
