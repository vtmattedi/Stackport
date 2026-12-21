/* eslint-disable security/detect-non-literal-fs-filename -- file is a Stackport-owned, completed backup artifact. */
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { B2Credentials } from "./scheduledSettings";
import { StorageProviderError, type BackupUpload, type ExternalBackupDownload, type ExternalBackupListing } from "./storageProvider";

export class B2Error extends StorageProviderError {}

function clientFor(settings: B2Credentials): S3Client {
  return new S3Client({
    region: settings.region,
    endpoint: `https://s3.${settings.region}.backblazeb2.com`,
    forcePathStyle: true,
    credentials: { accessKeyId: settings.keyId, secretAccessKey: settings.applicationKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 180_000, throwOnRequestTimeout: true },
    maxAttempts: 3,
  });
}

/** The transport seam lets integration tests exercise S3 requests against a disposable server. */
export const backblazeDeps = { client: clientFor };

function httpStatus(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}

function transferError(error: unknown): B2Error {
  if (error instanceof B2Error) return error;
  const status = httpStatus(error);
  if (status === 401 || status === 403) return new B2Error("Backblaze B2 denied access. Check the application key and its bucket, prefix, and read/write permissions.");
  if (status === 404) return new B2Error("Backblaze B2 could not find the bucket. Check the bucket and its region.");
  const retryable = status === undefined || status === 408 || status === 429 || status >= 500;
  return new B2Error(status ? `Backblaze B2 returned HTTP ${status}.` : "Could not reach Backblaze B2 or the transfer was interrupted.", retryable);
}

function scopePrefix(prefix: string): string {
  return prefix ? `${prefix}/` : "";
}

/** Check listing and write access without publishing an object or granting delete permission. */
export async function testB2(settings: B2Credentials): Promise<void> {
  const client = backblazeDeps.client(settings);
  const Bucket = settings.bucket;
  const Prefix = scopePrefix(settings.prefix);
  const Key = `${Prefix}.stackport-connection-test-${randomUUID()}`;
  try {
    await client.send(new ListObjectsV2Command({ Bucket, Prefix, MaxKeys: 1 }), { abortSignal: AbortSignal.timeout(15_000) });
    const created = await client.send(new CreateMultipartUploadCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(15_000) });
    if (!created.UploadId) throw new B2Error("Backblaze B2 did not return a multipart upload ID.");
    await client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId: created.UploadId }), { abortSignal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw transferError(error);
  } finally {
    client.destroy();
  }
}

export async function listB2Backups(settings: B2Credentials, cursor?: string): Promise<ExternalBackupListing> {
  const client = backblazeDeps.client(settings);
  try {
    const page = await client.send(new ListObjectsV2Command({ Bucket: settings.bucket, Prefix: scopePrefix(settings.prefix), ContinuationToken: cursor, MaxKeys: 100 }), { abortSignal: AbortSignal.timeout(15_000) });
    return { objects: (page.Contents ?? []).flatMap((entry) => entry.Key && entry.Size !== undefined &&
      isBackupKey(settings.prefix, entry.Key)
      ? [{ key: entry.Key, size: entry.Size, modifiedAt: entry.LastModified?.toISOString() ?? null }] : []), cursor: page.NextContinuationToken ?? null };
  } catch (error) { throw transferError(error); }
  finally { client.destroy(); }
}

const ARCHIVE_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

function isBackupKey(prefix: string, key: string): boolean {
  const start = scopePrefix(prefix);
  if (!key.startsWith(start)) return false;
  return new RegExp(`^${ARCHIVE_ID}/(configuration|full)/stackport-\\1-${ARCHIVE_ID}\\.spbackup$`).test(key.slice(start.length));
}

/** A project's own archive (projectBackupRuns.ts). It is restored from its run, so the instance archive listing leaves it out. */
export function isProjectBackupKey(prefix: string, key: string): boolean {
  const start = scopePrefix(prefix);
  if (!key.startsWith(start)) return false;
  return new RegExp(`^${ARCHIVE_ID}/projects/([1-9]\\d{0,15})/stackport-project-\\1-${ARCHIVE_ID}\\.spbackup$`).test(key.slice(start.length));
}

export async function downloadB2Backup(settings: B2Credentials, key: string, signal: AbortSignal): Promise<ExternalBackupDownload> {
  if (!isBackupKey(settings.prefix, key) && !isProjectBackupKey(settings.prefix, key)) throw new B2Error("Select a Stackport archive in the configured bucket and prefix.");
  const client = backblazeDeps.client(settings);
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: settings.bucket, Key: key }), { abortSignal: signal });
    if (!(result.Body instanceof Readable)) throw new B2Error("The backup provider did not return a readable archive.");
    const stream = result.Body;
    const abort = () => stream.destroy();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    return { stream, size: result.ContentLength ?? null, name: key.split("/").at(-1)!,
      close: () => { signal.removeEventListener("abort", abort); stream.destroy(); client.destroy(); } };
  } catch (error) { client.destroy(); throw transferError(error); }
}

export async function uploadBackupToB2(settings: B2Credentials, archive: BackupUpload, signal: AbortSignal): Promise<void> {
  const client = backblazeDeps.client(settings);
  const Bucket = settings.bucket;
  const Key = archive.key;
  // The multipart helper does not pass its signal to individual requests. Cancel data
  // requests at the transport and let the helper await its multipart cleanup request.
  const handler = client.config.requestHandler;
  const handle = handler.handle.bind(handler);
  handler.handle = (request, options) => handle(request, {
    ...options, abortSignal: request.method === "DELETE" ? AbortSignal.timeout(15_000) : signal,
  });
  const head = () => client.send(new HeadObjectCommand({ Bucket, Key }), { abortSignal: signal });
  function verify(remote: { ContentLength?: number; Metadata?: Record<string, string> }): void {
    if (remote.ContentLength !== archive.size || remote.Metadata?.sha256 !== archive.sha256) {
      throw new B2Error("The B2 object does not match this archive's size and SHA-256 metadata.");
    }
  }

  let stream: fs.ReadStream | undefined;
  try {
    // The previous process may have completed the transfer and stopped before recording success.
    const existing = await head().catch((error: unknown) => {
      if (httpStatus(error) === 404) return null;
      throw error;
    });
    if (existing) { verify(existing); return; }
    stream = fs.createReadStream(archive.file, { signal });
    await new Upload({
      client, params: {
        Bucket, Key, Body: stream, ContentLength: archive.size, ContentType: "application/octet-stream",
        Metadata: { sha256: archive.sha256 },
      },
      queueSize: 2, partSize: 32 * 1024 * 1024, leavePartsOnError: false,
    }).done();
    verify(await head());
  } catch (error) {
    throw transferError(error);
  } finally {
    stream?.destroy();
    client.destroy();
  }
}
