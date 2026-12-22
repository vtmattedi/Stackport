/* eslint-disable security/detect-non-literal-fs-filename -- export paths derive from database IDs, generated names, and verified fingerprints. */
import { createHash, createPrivateKey, randomBytes, X509Certificate } from "crypto";
import type Database from "better-sqlite3";
import * as fs from "fs/promises";
import { renameSync } from "fs";
import path from "path";
import { getDatabase } from "../../../config/database";
import { config } from "../../../config/env";
import { NGINX_CONTAINER } from "../../../shared/ingressNames";
import { logger } from "../../../shared/logger";
import { DOMAIN_RE } from "../domainName";
import { dockerRun } from "../networks";
import { assertCertificateHostnameAvailable } from "./claims";
import { runProjectCertificateAction, withCertbotLock } from "./operations";

export interface CertificateConsumer {
  service: string;
  target: string;
  gid: number;
}

export interface CertificateRestoreSuggestion {
  hostname: string;
  consumers: CertificateConsumer[];
}

export function certificateRestoreSuggestions(projectId: number, db: Database.Database = getDatabase()): CertificateRestoreSuggestion[] {
  const row = db.prepare("SELECT certificate_restore_suggestions FROM project_instances WHERE id = ?").get(projectId) as { certificate_restore_suggestions: string } | undefined;
  return JSON.parse(row?.certificate_restore_suggestions ?? "[]") as CertificateRestoreSuggestion[];
}

export function projectCertificateSuggestionsForArchive(db: Database.Database, projectId: number): CertificateRestoreSuggestion[] {
  const bindings = db.prepare("SELECT hostname, consumers FROM project_certificates WHERE instance_id = ? AND removing = 0").all(projectId) as Pick<BindingRow, "hostname" | "consumers">[];
  return [...certificateRestoreSuggestions(projectId, db), ...bindings.map(({ hostname, consumers }) => ({
    hostname, consumers: JSON.parse(consumers) as CertificateConsumer[],
  }))];
}

export function dismissCertificateSuggestion(projectId: number, hostname: string): void {
  const db = getDatabase();
  const remaining = certificateRestoreSuggestions(projectId, db).filter((suggestion) => suggestion.hostname !== hostname);
  db.prepare("UPDATE project_instances SET certificate_restore_suggestions = ? WHERE id = ?").run(JSON.stringify(remaining), projectId);
}

export function parseCertificateSuggestions(value: unknown): CertificateRestoreSuggestion[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error("Invalid project certificate suggestions.");
  const hostnames = new Set<string>();
  return value.map((entry: Partial<CertificateRestoreSuggestion> | null) => {
    const hostname = entry?.hostname;
    if (typeof hostname !== "string" || hostname.length > 253 || !DOMAIN_RE.test(hostname) || hostname !== hostname.toLowerCase() || hostnames.has(hostname)) {
      throw new Error("Invalid project certificate suggestion hostname.");
    }
    hostnames.add(hostname);
    return { hostname, consumers: parseCertificateConsumers(entry?.consumers) };
  });
}

interface BindingRow {
  id: number;
  instance_id: number;
  hostname: string;
  lineage: string;
  consumers: string;
  removing: number;
  fingerprint: string | null;
  expires_at: string | null;
  issued_fingerprint: string | null;
  last_issue_attempt: number | null;
  revision: number;
  published_revision: number | null;
  issue_error: string | null;
  delivery_error: string | null;
}

export function listProjectCertificates(projectId: number): BindingRow[] {
  return getDatabase().prepare("SELECT * FROM project_certificates WHERE instance_id = ? ORDER BY hostname").all(projectId) as BindingRow[];
}

function findBinding(id: number): BindingRow | undefined {
  return getDatabase().prepare("SELECT * FROM project_certificates WHERE id = ?").get(id) as BindingRow | undefined;
}

export function certificateConsumers(binding: BindingRow): CertificateConsumer[] {
  return JSON.parse(binding.consumers) as CertificateConsumer[];
}

export function parseCertificateConsumers(input: unknown): CertificateConsumer[] {
  if (!Array.isArray(input) || !input.length || input.length > 32) throw new Error("Select between 1 and 32 certificate consumers.");
  const mounts = new Set<string>();
  return input.map((entry: Partial<CertificateConsumer> | null) => {
    if (!entry || typeof entry.service !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(entry.service)) throw new Error("Invalid Compose service.");
    const { service, target, gid } = entry;
    if (typeof target !== "string" || !/^\/(etc|run|opt|var|srv|app|tls|certs)\/[a-z0-9_./-]+$/i.test(target) ||
      path.posix.normalize(target) !== target || target.endsWith("/") || target === "/var/run" || target.startsWith("/var/run/")) {
      throw new Error("Choose a dedicated absolute certificate directory in the container.");
    }
    if (typeof gid !== "number" || !Number.isSafeInteger(gid) || gid < 0 || gid > 2147483647) throw new Error("Invalid certificate reader group ID.");
    const key = `${service}:${target}`;
    if (mounts.has(key)) throw new Error("A certificate mount was selected twice.");
    mounts.add(key);
    return { service, target, gid };
  });
}

export function createProjectCertificate(projectId: number, input: unknown, consumers: CertificateConsumer[]): BindingRow {
  const hostname = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (hostname.length > 253 || !DOMAIN_RE.test(hostname)) throw new Error("Enter one exact DNS hostname.");
  if (hostname === config.stackportDomain.trim().toLowerCase()) throw new Error("Hostname is reserved for Stackport.");
  const db = getDatabase();
  return db.transaction(() => {
    assertCertificateHostnameAvailable(db, hostname, projectId);
    if (db.prepare("SELECT 1 FROM project_certificates WHERE hostname = ?").get(hostname)) throw new Error("This hostname already has a managed certificate.");
    const result = db.prepare("INSERT INTO project_certificates(instance_id, hostname, lineage, consumers) VALUES (?, ?, ?, ?)")
      .run(projectId, hostname, `stackport-project-${randomBytes(16).toString("hex")}`, JSON.stringify(consumers));
    dismissCertificateSuggestion(projectId, hostname);
    return findBinding(Number(result.lastInsertRowid))!;
  }).immediate();
}

export function updateCertificateConsumers(binding: BindingRow, consumers: CertificateConsumer[]): void {
  const result = getDatabase().prepare("UPDATE project_certificates SET consumers = ?, revision = revision + 1, delivery_error = NULL WHERE id = ? AND revision = ? AND removing = 0")
    .run(JSON.stringify(consumers), binding.id, binding.revision);
  if (!result.changes) throw new Error("The certificate binding changed. Refresh and try again.");
}

export function markCertificateRemoving(binding: BindingRow): void {
  getDatabase().prepare("UPDATE project_certificates SET removing = 1, revision = revision + 1 WHERE id = ? AND removing = 0").run(binding.id);
}

export function projectCertificateDeploymentPending(projectId: number, db: Database.Database = getDatabase()): boolean {
  if (certificateRestoreSuggestions(projectId, db).length > 0) return true;
  return !!db.prepare(`
    SELECT 1 FROM project_certificates WHERE instance_id = ? AND removing = 0 AND
    (published_revision IS NULL OR published_revision <> revision OR fingerprint IS NULL OR expires_at IS NULL OR expires_at <= ?)
  `).get(projectId, new Date().toISOString());
}

/** Hold SQLite's writer lock across the filesystem commit so a revocation cannot interleave with it. */
export function commitCertificatePublication(binding: Pick<BindingRow, "id" | "revision">, publish: () => void): boolean {
  const db = getDatabase();
  return db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM project_certificates WHERE id = ? AND revision = ? AND removing = 0").get(binding.id, binding.revision)) return false;
    publish();
    return true;
  }).immediate();
}

function exportRoot(binding: BindingRow, host: boolean): string {
  const data = host && config.hostDataDir ? config.hostDataDir : path.dirname(path.resolve(config.deployRoot));
  return path.join(data, "certificate-exports", String(binding.instance_id), binding.lineage);
}

export function certificateMountSource(binding: BindingRow, consumer: CertificateConsumer, host = true): string {
  const key = createHash("sha256").update(JSON.stringify(consumer)).digest("hex");
  return path.join(exportRoot(binding, host), key);
}

export function verifyCertificatePair(hostname: string, fullchain: string, key: string): { fingerprint: string; expiresAt: string } {
  const cert = new X509Certificate(fullchain);
  if (cert.subjectAltName?.toLowerCase() !== `dns:${hostname}` || !cert.checkPrivateKey(createPrivateKey(key))) {
    throw new Error("Issued certificate does not match the authorized hostname and private key.");
  }
  if (cert.validFromDate > new Date() || cert.validToDate <= new Date()) throw new Error("Issued certificate is outside its validity period.");
  return { fingerprint: cert.fingerprint256, expiresAt: cert.validToDate.toISOString() };
}

async function readLineage(binding: BindingRow): Promise<{ fullchain: string; key: string } | null> {
  return withCertbotLock(async () => {
    const base = `/etc/letsencrypt/live/${binding.lineage}`;
    const exists = (await dockerRun(["exec", "--user", "0", NGINX_CONTAINER, "sh", "-c",
      'if test -f "$1/fullchain.pem"; then for f in fullchain privkey; do p=$(readlink -f "$1/$f.pem") || exit 1; case "$p" in "$2/$f"[0-9]*.pem) ;; *) exit 1;; esac; done; printf present; fi',
      "sh", base, `/etc/letsencrypt/archive/${binding.lineage}`])).trim();
    if (!exists) return null;
    try {
      const fullchain = await dockerRun(["exec", "--user", "0", NGINX_CONTAINER, "cat", `${base}/fullchain.pem`]);
      const key = await dockerRun(["exec", "--user", "0", NGINX_CONTAINER, "cat", `${base}/privkey.pem`]);
      return { fullchain, key };
    } catch {
      throw new Error("Could not read the project certificate lineage.");
    }
  });
}

async function setReaderGroup(file: string, gid: number): Promise<void> {
  if (process.getgid?.() === gid) return;
  await dockerRun(["exec", "--user", "0", "stackport", "chgrp", String(gid), file]);
}

async function publish(binding: BindingRow, consumer: CertificateConsumer, material: { fullchain: string; key: string }, fingerprint: string): Promise<boolean> {
  const directory = certificateMountSource(binding, consumer, false);
  const { gid } = consumer;
  const fingerprintName = fingerprint.replaceAll(":", "").toLowerCase();
  const current = path.join(directory, "current");
  await fs.mkdir(directory, { recursive: true, mode: 0o750 });
  await setReaderGroup(directory, gid);
  const linked = await fs.readlink(current).catch(() => null);
  const filesMatch = !!linked && linked.startsWith(fingerprintName) && await Promise.all([
    fs.readFile(path.join(current, "fullchain.pem"), "utf8"),
    fs.readFile(path.join(current, "privkey.pem"), "utf8"),
  ]).then(([chain, key]) => chain === material.fullchain && key === material.key).catch(() => false);
  let generation = linked;
  if (!filesMatch) {
    const nextGeneration = `${fingerprintName}-${randomBytes(8).toString("hex")}`;
    generation = nextGeneration;
    // Stage outside the service's bind mount. The generation becomes visible only inside the writer lock.
    const work = await fs.mkdtemp(path.join(path.dirname(directory), ".staging-"));
    const staging = path.join(work, "generation");
    const link = path.join(work, "current");
    try {
      await fs.mkdir(staging, { mode: 0o700 });
      for (const [name, bytes] of [["fullchain.pem", material.fullchain], ["privkey.pem", material.key]]) {
        const file = path.join(staging, name);
        await fs.writeFile(file, bytes, { mode: 0o640, flag: "wx" });
        await setReaderGroup(file, gid);
      }
      await setReaderGroup(staging, gid);
      await fs.chmod(staging, 0o750);
      await fs.symlink(nextGeneration, link);
      if (!commitCertificatePublication(binding, () => {
        renameSync(staging, path.join(directory, nextGeneration));
        renameSync(link, current);
      })) return false;
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }
  // A consumer may have resolved the previous generation just before publication.
  for (const name of await fs.readdir(directory)) {
    // eslint-disable-next-line security/detect-unsafe-regex -- both hexadecimal groups are fixed-length.
    if (name === generation || !/^[0-9a-f]{64}(?:-[0-9a-f]{16})?$/.test(name)) continue;
    const old = path.join(directory, name);
    const info = await fs.stat(old);
    if (Date.now() - Math.max(info.mtimeMs, (await fs.lstat(current)).mtimeMs) > 3600_000) {
      await fs.rm(old, { recursive: true, force: true });
    }
  }
  return true;
}

const pending = new Map<number, Promise<void>>();

export function reconcileProjectCertificate(id: number, issue = false): Promise<void> {
  const previous = pending.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => reconcile(id, issue)).finally(() => {
    if (pending.get(id) === next) pending.delete(id);
  });
  pending.set(id, next);
  return next;
}

async function reconcile(id: number, issue: boolean): Promise<void> {
  const binding = findBinding(id);
  if (!binding || binding.removing) return;
  const db = getDatabase();
  try {
    assertCertificateHostnameAvailable(db, binding.hostname, binding.instance_id);
    let material = await readLineage(binding);
    if (!material && issue) {
      db.prepare("UPDATE project_certificates SET last_issue_attempt = ? WHERE id = ?").run(Date.now(), id);
      const result = await runProjectCertificateAction(binding.hostname, binding.lineage, "issue");
      if (!result.ok) {
        db.prepare("UPDATE project_certificates SET issue_error = ? WHERE id = ? AND revision = ? AND removing = 0").run(result.output.slice(0, 1200), id, binding.revision);
        return;
      }
      material = await readLineage(binding);
    }
    if (!material) return;
    const cert = verifyCertificatePair(binding.hostname, material.fullchain, material.key);
    db.prepare("UPDATE project_certificates SET issue_error = NULL, issued_fingerprint = ? WHERE id = ? AND revision = ? AND removing = 0").run(cert.fingerprint, id, binding.revision);
    for (const consumer of certificateConsumers(binding)) {
      const current = findBinding(id);
      if (!current || current.removing || current.revision !== binding.revision) return;
      if (!await publish(binding, consumer, material, cert.fingerprint)) return;
    }
    db.prepare("UPDATE project_certificates SET fingerprint = ?, expires_at = ?, published_revision = ?, delivery_error = NULL WHERE id = ? AND revision = ? AND removing = 0")
      .run(cert.fingerprint, cert.expiresAt, binding.revision, id, binding.revision);
  } catch (err) {
    logger.warn({ certificateId: id }, "project certificate publication failed");
    db.prepare("UPDATE project_certificates SET delivery_error = ? WHERE id = ? AND revision = ? AND removing = 0")
      .run((err instanceof Error ? err.message : "Publication failed").slice(0, 500), id, binding.revision);
  }
}

export async function reconcileProjectCertificates(): Promise<void> {
  const rows = getDatabase().prepare("SELECT id, last_issue_attempt FROM project_certificates WHERE removing = 0").all() as Pick<BindingRow, "id" | "last_issue_attempt">[];
  for (const row of rows) {
    await reconcileProjectCertificate(row.id, row.last_issue_attempt == null || Date.now() - row.last_issue_attempt > 3600_000);
  }
  const removing = getDatabase().prepare("SELECT DISTINCT instance_id FROM project_certificates WHERE removing = 1").all() as { instance_id: number }[];
  for (const { instance_id: projectId } of removing) {
    await cleanupProjectCertificates(projectId).catch(() => logger.warn({ projectId }, "project certificate cleanup pending"));
  }
}

type MountInfo = { Source: string; Destination: string; RW: boolean };
export async function runningCertificateMounts(composeProject?: string, includeStopped = false): Promise<{ service: string; mounts: MountInfo[] }[]> {
  const filter = composeProject ? ["--filter", `label=com.docker.compose.project=${composeProject}`] : [];
  const ids = (await dockerRun(["ps", ...(includeStopped ? ["-a"] : []), "-q", ...filter])).trim().split(/\s+/).filter(Boolean);
  if (!ids.length) return [];
  const output = await dockerRun(["inspect", "--format", '{{json (index .Config.Labels "com.docker.compose.service")}} {{json .Mounts}}', ...ids]);
  return output.trim().split(/\r?\n/).map((line) => {
    const separator = line.indexOf(" ");
    return { service: JSON.parse(line.slice(0, separator)) as string, mounts: JSON.parse(line.slice(separator + 1)) as MountInfo[] };
  });
}

export function bindingMounted(binding: BindingRow, containers: Awaited<ReturnType<typeof runningCertificateMounts>>): boolean {
  return certificateConsumers(binding).every((consumer) => {
    const service = containers.filter((container) => container.service === consumer.service);
    return service.length > 0 && service.every(({ mounts }) => mounts.some((mount) =>
      !mount.RW && mount.Source === certificateMountSource(binding, consumer) && mount.Destination === consumer.target));
  });
}

export async function cleanupProjectCertificates(projectId: number): Promise<void> {
  // A container from an older Compose namespace may still hold the same bind mount.
  const remaining = await runningCertificateMounts(undefined, true);
  const mounted = new Set(remaining.flatMap(({ mounts }) => mounts.map(({ Source }) => Source)));
  for (const binding of listProjectCertificates(projectId)) {
    const hostRoot = exportRoot(binding, true);
    if (!binding.removing) {
      const localRoot = exportRoot(binding, false);
      const wanted = new Set(certificateConsumers(binding).map((consumer) => certificateMountSource(binding, consumer)));
      for (const directory of await fs.readdir(localRoot).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; return []; })) {
        const hostSource = path.join(hostRoot, directory);
        if (/^[a-f0-9]{64}$/.test(directory) && !wanted.has(hostSource) && !mounted.has(hostSource)) {
          await fs.rm(path.join(localRoot, directory), { recursive: true, force: true });
        }
      }
      continue;
    }
    if ([...mounted].some((source) => source.startsWith(`${hostRoot}/`))) continue;
    await pending.get(binding.id)?.catch(() => undefined);
    const lineage = await readLineage(binding);
    if (lineage) {
      const result = await runProjectCertificateAction(binding.hostname, binding.lineage, "delete");
      if (!result.ok) throw new Error("Could not retire the project certificate lineage.");
    }
    await fs.rm(exportRoot(binding, false), { recursive: true, force: true });
    getDatabase().prepare("DELETE FROM project_certificates WHERE id = ? AND removing = 1").run(binding.id);
  }
}
