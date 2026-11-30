import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import { S3Client } from "@aws-sdk/client-s3";
import app from "../src/app";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { config } from "../src/config/env";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { encryptSecret } from "../src/shared/crypto";
import { backblazeDeps, downloadB2Backup, listB2Backups, testB2, uploadBackupToB2 } from "../src/modules/backup/backblaze";
import { sha256Backup } from "../src/modules/backup/backupFiles";

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

test("B2 transfer streams a multipart archive, verifies metadata, and reuses an already completed object", async () => {
  const file = path.join(path.dirname(config.sqlitePath), "b2-upload.spbackup");
  const size = 32 * 1024 * 1024 + 11;
  fs.writeFileSync(file, Buffer.alloc(0));
  fs.truncateSync(file, size);
  const sha256 = await sha256Backup(file);
  let uploaded = false;
  let initiated = 0;
  let aborted = 0;
  let heads = 0;
  let canceledRequest = false;
  const cancellation = new AbortController();
  const parts = new Map<number, Buffer>();
  let metadata: string | undefined;
  const failures: unknown[] = [];
  const recoverableKey = "instance/6baa8514-e40a-4093-baa6-09907ca9f629/configuration/stackport-configuration-325b7c09-cbfd-467e-8793-17fbb5abeaf7.spbackup";

  const server = createServer((req, res) => {
    void (async () => {
      assert.match(String(req.headers.authorization), /^AWS4-HMAC-SHA256 /);
      const url = new URL(req.url ?? "/", "http://localhost");
      const xml = (content: string) => { res.setHeader("content-type", "application/xml"); res.end(content); };
      if (req.method === "GET" && url.searchParams.has("list-type")) {
        assert.equal(url.searchParams.get("prefix"), "instance/");
        if (url.searchParams.get("continuation-token") === "page-2") {
          xml(`<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${recoverableKey}</Key><Size>7</Size></Contents><Contents><Key>instance/other-file</Key><Size>6</Size></Contents></ListBucketResult>`);
        } else {
          xml("<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken></ListBucketResult>");
        }
      } else if (req.method === "GET" && url.pathname.endsWith(recoverableKey)) {
        res.writeHead(200, { "content-length": "7" }).end("archive");
      } else if (req.method === "POST" && url.searchParams.has("uploads")) {
        initiated += 1;
        if (!url.pathname.includes("connection-test")) metadata = String(req.headers["x-amz-meta-sha256"]);
        xml("<InitiateMultipartUploadResult><UploadId>fixture-id</UploadId></InitiateMultipartUploadResult>");
      } else if (req.method === "DELETE" && url.searchParams.has("uploadId")) {
        aborted += 1;
        res.writeHead(204).end();
      } else if (req.method === "PUT" && url.pathname.endsWith("/cancel.spbackup") && url.searchParams.get("partNumber") === "1") {
        req.socket.once("close", () => { canceledRequest = true; });
        req.once("data", () => cancellation.abort());
        req.resume();
      } else if (req.method === "PUT" && url.searchParams.has("partNumber")) {
        const part = Number(url.searchParams.get("partNumber"));
        parts.set(part, await bodyOf(req));
        res.setHeader("etag", `"part-${part}"`);
        res.end();
      } else if (req.method === "POST" && url.searchParams.has("uploadId")) {
        assert.ok(!url.pathname.endsWith("/cancel.spbackup"), "an aborted upload cannot be completed");
        assert.match((await bodyOf(req)).toString(), /<PartNumber>2<\/PartNumber>/);
        const combined = createHash("sha256");
        combined.update(parts.get(1)!);
        combined.update(parts.get(2)!);
        assert.equal(combined.digest("hex"), sha256);
        uploaded = true;
        xml("<CompleteMultipartUploadResult><ETag>multipart-etag</ETag></CompleteMultipartUploadResult>");
      } else if (req.method === "HEAD") {
        heads += 1;
        if (!uploaded || url.pathname.endsWith("/cancel.spbackup")) { res.writeHead(404).end(); return; }
        res.setHeader("content-length", String(size));
        res.setHeader("x-amz-meta-sha256", metadata!);
        res.end();
      } else throw new Error(`Unexpected storage request: ${req.method} ${url.pathname}`);
    })().catch((error: unknown) => { failures.push(error); res.writeHead(400).end(); });
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const original = backblazeDeps.client;
  backblazeDeps.client = (settings) => new S3Client({
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: settings.region, forcePathStyle: true, maxAttempts: 1,
    credentials: { accessKeyId: settings.keyId, secretAccessKey: settings.applicationKey },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });
  try {
    const settings = { region: "us-west-004", bucket: "fixture-bucket", prefix: "instance", keyId: "fixture-id", applicationKey: "fixture-key" };
    await testB2(settings);
    const backup = { file, key: "instance/backup.spbackup", sha256, size };
    await uploadBackupToB2(settings, backup, AbortSignal.timeout(20_000));
    await uploadBackupToB2(settings, backup, AbortSignal.timeout(20_000));
    assert.equal(initiated, 2, "one connection test and one upload");
    assert.equal(aborted, 1, "the connection test does not publish an object");
    assert.equal(heads, 3);
    assert.equal(parts.size, 2);
    assert.deepEqual(failures, []);
    await assert.rejects(uploadBackupToB2(settings, { ...backup, sha256: "different" }, AbortSignal.timeout(5000)), /does not match/);
    assert.equal(initiated, 2, "a mismatched existing object is preserved");
    await assert.rejects(uploadBackupToB2(settings, { ...backup, key: "instance/cancel.spbackup" },
      AbortSignal.any([cancellation.signal, AbortSignal.timeout(5000)])), /interrupted/);
    const deadline = Date.now() + 5000;
    while ((!canceledRequest || aborted < 2) && Date.now() < deadline) await delay(10);
    assert.equal(cancellation.signal.aborted, true);
    assert.equal(canceledRequest, true, "cancellation closes an active upload request");
    assert.equal(aborted, 2, "the multipart upload is removed after cancellation");
    const first = await listB2Backups(settings);
    assert.equal(first.cursor, "page-2");
    const second = await listB2Backups(settings, first.cursor);
    assert.deepEqual(second.objects, [{ key: recoverableKey, size: 7, modifiedAt: null }]);
    const recovery = await downloadB2Backup(settings, recoverableKey, AbortSignal.timeout(5000));
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of recovery.stream) chunks.push(chunk as Buffer);
      assert.equal(Buffer.concat(chunks).toString(), "archive");
    } finally { recovery.close(); }
    await assert.rejects(() => downloadB2Backup(settings, "outside/other-file", AbortSignal.timeout(5000)), /configured bucket and prefix/);
    const db = initializeDatabase();
    const credentialId = Number(db.prepare("INSERT INTO credentials (type, alias, username, secret_enc) VALUES ('backblaze_b2', 'fixture-storage', ?, ?)")
      .run(settings.keyId, encryptSecret(settings.applicationKey)).lastInsertRowid);
    const dashboard = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => dashboard.once("listening", resolve));
    try {
      const token = issueAuthToken("admin");
      const base = `http://127.0.0.1:${(dashboard.address() as AddressInfo).port}/api/backup`;
      const call = (route: string, method = "GET", body?: unknown) => fetch(base + route, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const destination = { region: "https://s3.us-west-004.backblazeb2.com/", bucket: "Fixture.Bucket", prefix: "/instance/", credentialId, enabled: false };
      const badRegion = await call("/scheduled/settings", "PATCH", { b2: { ...destination, region: "https://s3.us-west-004.backblazeb2.com.example.test" } });
      assert.equal(badRegion.status, 400);
      assert.match(((await badRegion.json()) as { error: string }).error, /Backblaze B2 region/);
      const badBucket = await call("/scheduled/settings", "PATCH", { b2: { ...destination, bucket: "fixture..bucket" } });
      assert.equal(badBucket.status, 400);
      assert.match(((await badBucket.json()) as { error: string }).error, /bucket name/);
      const badPrefix = await call("/scheduled/settings", "PATCH", { b2: { ...destination, prefix: "\ud800" } });
      assert.equal(badPrefix.status, 400);
      assert.match(((await badPrefix.json()) as { error: string }).error, /object prefix/);

      const abortedBeforeTests = aborted;
      const readOnly = await call("/external/backblaze-b2/test", "POST", { destination });
      assert.equal(readOnly.status, 200);
      assert.deepEqual(await readOnly.json(), { ok: true, verified: "list" });
      assert.equal(aborted, abortedBeforeTests);
      assert.equal((await call("/external/backblaze-b2/objects")).status, 409, "testing a draft does not connect the provider");
      const writable = await call("/external/backblaze-b2/test", "POST", { destination: { ...destination, enabled: true } });
      assert.equal(writable.status, 200);
      assert.deepEqual(await writable.json(), { ok: true, verified: "list-and-write" });
      assert.equal(aborted, abortedBeforeTests + 1);

      const saved = await call("/scheduled/settings", "PATCH", { b2: destination });
      assert.equal(saved.status, 200);
      const connection = ((await saved.json()) as { b2: { revision: string } }).b2;
      const { revision } = connection;
      assert.match(revision, /^[a-f0-9]{64}$/);
      assert.deepEqual(connection, { region: "us-west-004", bucket: "fixture.bucket", prefix: "instance", credentialId, enabled: false, revision });
      const listed = await call(`/external/backblaze-b2/objects?cursor=page-2&revision=${revision}`);
      assert.equal(listed.status, 200);
      assert.deepEqual(await listed.json(), { objects: [{ key: recoverableKey, size: 7, modifiedAt: null }], cursor: null });

      const changed = await call("/scheduled/settings", "PATCH", { b2: { ...destination, bucket: "fixture.other" } });
      assert.equal(changed.status, 200);
      assert.notEqual(((await changed.json()) as { b2: { revision: string } }).b2.revision, revision);
      const stale = [
        await call(`/external/backblaze-b2/objects?revision=${revision}`),
        await call(`/external/backblaze-b2/download?key=${encodeURIComponent(recoverableKey)}&revision=${revision}`),
        await call("/restore/external/backblaze-b2", "POST", { key: recoverableKey, revision }),
      ];
      for (const response of stale) {
        assert.equal(response.status, 409);
        assert.match(((await response.json()) as { error: string }).error, /destination changed/);
      }
    } finally {
      dashboard.closeAllConnections();
      await new Promise<void>((resolve) => dashboard.close(() => resolve()));
      closeDatabase();
    }
    assert.deepEqual(failures, []);
  } finally {
    backblazeDeps.client = original;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
