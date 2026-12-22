/* eslint-disable security/detect-non-literal-fs-filename -- paths are Stackport's own data directory and names it generated or validated. */
import { execFile } from "child_process";
import { randomUUID } from "node:crypto";
import fs from "fs";
import path from "path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "util";
import type Database from "better-sqlite3";
import { config } from "../../config/env";
import { getDatabase } from "../../config/database";
import { auditLog, logger } from "../../shared/logger";
import { FULL_BACKUP_MAX_UPLOAD_BYTES } from "../../shared/backupLimits";
import { currentVolumeRoots } from "../deployments/compose/managedVolumes";
import { deployProject } from "../deployments/operations";
import { getInstance } from "../projects/instances";
import { healthChecker } from "../deployments/health";
import { runCertbotAction } from "../ingress/certificates/operations";
import { certificateRestoreSuggestions } from "../ingress/certificates/projectExports";
import { listProjectDomains, setProjectDomainSsl } from "../ingress/domains";
import { writeNginxConfig } from "../ingress/nginx/configWriter";
import { currentImage, updaterRunArgs } from "../maintenance/selfUpdate";
import { ArchiveError, readArchiveAsync, readEntryBufferAsync, writeEntryToAsync } from "./archive";
import { backupWriteGuard, ensureBackupSpace, restoreDir } from "./backupFiles";
export { restoreDir } from "./backupFiles";
import { FULL_FORMAT, FULL_MANIFEST, INSTANCE_PART, type FullManifest, type FullProject } from "./fullBackup";
import { INSTANCE_NAME_KEY } from "./instance";
import { importProject, legacyProjectStorageNotes, type ImportProjectResult } from "./projectArchive";
import { describeInstallation, RestoreRefused, type CurrentInstallation, type Finding, type RestoreMode } from "./restore";
import { verifyInWorker } from "./backupWorkers";
import { DockerVolumeEngine, type VolumeEngine } from "./volumeEngine";

/**
 * Restoring a full backup from the dashboard. Three phases, each of which survives what the next one does to this process:
 *
 *   1. upload and inspect (`receiveUpload`, `inspectFull`): the file is received, opened with the passphrase, its parts checked against `full.json`, and a preview made.
 *      Nothing is changed. The parts are kept in the data directory (outside the database a restore replaces).
 *   2. restore the instance (`confirmFull`): the same `stackport restore` an operator runs, started in a detached container exactly as the dashboard's update is,
 *      because it stops this app, replaces its database and adopts the archive's encryption keys into the host's secrets.env. The passphrase goes in a file the host
 *      script reads once and removes. A plan of the projects to bring back is written first.
 *   3. bring the projects back (`finishProjects`): this instance, now the restored one, imports each project's archive (verified against its digest), starts the ones
 *      that were running, and issues certificates for the hostnames that served TLS. It needs the passphrase again: it is never kept.
 */

const exec = promisify(execFile);
const RESTORER = "stackport-restorer";
const MAX_MANIFEST = 4 * 1024 * 1024;

export class RestoreError extends Error {
  constructor(readonly status: number, message: string, readonly code = "restore") { super(message); }
}

const uploadFile = (): string => path.join(restoreDir(), "upload.spbackup");
const partsDir = (): string => path.join(restoreDir(), "parts");
const planFile = (): string => path.join(restoreDir(), "plan.json");
const passphraseFile = (): string => path.join(restoreDir(), ".passphrase");
const hostRestoreDir = (): string => path.posix.join(currentVolumeRoots().hostDataRoot.split(path.sep).join("/"), "restore");

/** What this module calls out to, so a test can stand in for Docker and the host. */
export const restoreDeps = {
  engine: (): Promise<VolumeEngine | null> => DockerVolumeEngine.create(),
  /** Starts `stackport restore` on the host, detached. Resolves once it has started, not when it is done. */
  launchHostRestore: async (hostFile: string, mode: RestoreMode, hostPassphraseFile: string): Promise<void> => {
    await exec("docker", ["rm", "--force", RESTORER]).catch(() => undefined);
    await exec("docker", updaterRunArgs(await currentImage(), RESTORER, ["/usr/local/bin/stackport", "restore", hostFile, "--mode", mode, "--yes"], { detach: true, env: [`STACKPORT_BACKUP_PASSPHRASE_FILE=${hostPassphraseFile}`] }), { timeout: 60_000 });
  },
  hostRestoreStatus: async (): Promise<{ state: "none" | "running" | "done" | "failed"; output: string }> => {
    try {
      const info = JSON.parse((await exec("docker", ["inspect", RESTORER])).stdout)[0] as { State: { Running: boolean; ExitCode: number } };
      const logs = await exec("docker", ["logs", "--tail", "200", RESTORER]);
      const output = [logs.stdout, logs.stderr].filter(Boolean).join("\n").slice(-20_000);
      return { state: info.State.Running ? "running" : info.State.ExitCode === 0 ? "done" : "failed", output };
    } catch { return { state: "none", output: "" }; }
  },
  issueSsl: async (projectId: number, domain: string): Promise<{ ok: boolean; output: string }> => {
    const row = listProjectDomains(projectId).find((d) => d.domain.toLowerCase() === domain.toLowerCase());
    if (!row?.service || !row.containerPort) return { ok: false, output: `${domain} has no compose service and port to route to.` };
    const cert = await runCertbotAction(row.domain, "issue");
    if (!cert.ok) return { ok: false, output: cert.output };
    setProjectDomainSsl(projectId, row.id, true);
    const applied = await writeNginxConfig();
    return { ok: applied.ok, output: applied.ok ? cert.output : applied.output };
  },
  deploy: (projectId: number, branch: string | null, commit: string | null): Promise<{ ok: boolean; output: string }> => deployProject(projectId, "manual", branch, commit),
  publish: async (): Promise<void> => {
    const result = await writeNginxConfig();
    if (!result.ok) throw new Error(result.output || "The restored routes could not be applied.");
  },
};

// ── 1. upload and inspect ──────────────────────────────────────────────────

let stagingInput = false;
let launchingHost = false;

async function withRestoreInput<T>(operation: () => Promise<T>): Promise<T> {
  if (stagingInput || fs.existsSync(planFile())) throw new RestoreError(409, "A restore is already being prepared or applied on this instance.", "busy");
  stagingInput = true;
  try { return await operation(); }
  finally { stagingInput = false; }
}

/** Receives the file from the request body. One request: a restore that is cut short starts again. */
export async function receiveUpload(body: NodeJS.ReadableStream, declaredSize: number | null, maxBytes = FULL_BACKUP_MAX_UPLOAD_BYTES): Promise<{ size: number }> {
  if (declaredSize !== null && (!Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > maxBytes)) throw new RestoreError(413, "The file's size is not acceptable.", "too-large");
  return withRestoreInput(async () => {
    fs.mkdirSync(restoreDir(), { recursive: true, mode: 0o700 });
    const partial = `${uploadFile()}.partial`;
    fs.rmSync(partial, { force: true });
    const checkWrite = backupWriteGuard(restoreDir());
    const out = fs.createWriteStream(partial, { flags: "wx", mode: 0o600 });
    let size = 0;
    try {
      await pipeline(body, new Transform({ transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) { callback(new RestoreError(413, "The file is larger than this instance accepts.", "too-large")); return; }
        try { checkWrite(chunk.length); callback(null, chunk); }
        catch (error) { callback(error as Error); }
      } }), out);
      if (size === 0) throw new RestoreError(400, "The file is empty.", "empty");
      if (declaredSize !== null && size !== declaredSize) throw new RestoreError(400, "The archive download or upload was interrupted.", "incomplete");
      fs.rmSync(path.join(restoreDir(), "inspected.json"), { force: true });
      fs.rmSync(partsDir(), { recursive: true, force: true });
      fs.renameSync(partial, uploadFile());
      job = null;
      return { size };
    } finally { fs.rmSync(partial, { force: true }); }
  });
}

export interface RestorePreview {
  previewId: string;
  configurationOnly: boolean;
  source: { instance: { id: string; name: string }; createdAt: string; stackportVersion: string };
  projects: { id: number; name: string; size: number; wasRunning: boolean; hostnames: string[] }[];
  instanceSize: number;
  findings: Finding[];
  current: CurrentInstallation & { name: string | null };
  notCarried: string[];
  /** The name to type to confirm: this instance's own. */
  confirmName: string;
}

function validManifest(value: unknown): value is FullManifest {
  const m = value as FullManifest;
  const part = (p: unknown): boolean => !!p && typeof (p as { name?: unknown }).name === "string" && Number.isSafeInteger((p as { size: number }).size) && /^[0-9a-f]{64}$/.test(String((p as { sha256: unknown }).sha256));
  return !!m && m.kind === "full" && m.format === FULL_FORMAT && typeof m.createdAt === "string" && !!m.source?.instance && part(m.instance) && m.instance.name === INSTANCE_PART
    && Array.isArray(m.projects) && m.projects.every((p) => part(p) && p.name === `parts/project-${p.id}.spbackup` && Number.isInteger(p.id) && typeof p.projectName === "string" && p.projectName.length > 0 && p.projectName.length <= 200 && Array.isArray(p.hostnames))
    && m.projects.every((p) => p.storageNotes === undefined || (Array.isArray(p.storageNotes) && p.storageNotes.every((note) => typeof note === "string")))
    && m.projects.every((p) => p.secondaryInstance === undefined || (
      p.secondaryInstance && Number.isInteger(p.secondaryInstance.primaryId) && p.secondaryInstance.primaryId < p.id
      && (p.secondaryInstance.envMode === "independent" || p.secondaryInstance.envMode === "shared_primary") && typeof p.secondaryInstance.commentOnPullRequest === "boolean"
      && m.projects.some((parent) => parent.id === p.secondaryInstance?.primaryId && parent.secondaryInstance === undefined)
    ))
    && new Set(m.projects.map((p) => p.id)).size === m.projects.length && Array.isArray(m.notCarried);
}

/** Opens the uploaded file, checks every part against `full.json`, and describes what a restore would do. Changes nothing but the files it extracts. */
export function inspectFull(passphrase: string, db: Database.Database = getDatabase()): Promise<RestorePreview> {
  return withRestoreInput(() => inspectStaged(passphrase, db));
}

async function inspectStaged(passphrase: string, db: Database.Database): Promise<RestorePreview> {
  if (!fs.existsSync(uploadFile())) throw new RestoreError(409, "Upload a full backup first.", "no-upload");
  validateRestorePassphrase(passphrase);
  const previewId = randomUUID();
  fs.rmSync(path.join(restoreDir(), "inspected.json"), { force: true });
  fs.rmSync(partsDir(), { recursive: true, force: true });
  fs.mkdirSync(partsDir(), { recursive: true, mode: 0o700 });
  const name = (db.prepare("SELECT value FROM app_meta WHERE key = ?").get(INSTANCE_NAME_KEY) as { value: string } | undefined)?.value ?? null;
  const current = { ...describeInstallation(config.sqlitePath), name };
  let first: string | undefined;
  try {
    await readArchiveAsync(uploadFile(), passphrase, async (entry) => { first = entry.name; return "stop"; });
    if (first === "manifest.json") {
      await ensureBackupSpace(restoreDir(), fs.statSync(uploadFile()).size);
      const { manifest, findings } = await verifyInWorker(uploadFile(), passphrase, restoreDir());
      if (findings.some((finding) => finding.level === "error")) throw new RestoreRefused(findings);
      fs.writeFileSync(path.join(restoreDir(), "inspected.json"), JSON.stringify({ previewId, configuration: { instance: manifest.instance } }), { mode: 0o600 });
      return { previewId, configurationOnly: true, source: { instance: manifest.instance, createdAt: manifest.createdAt, stackportVersion: manifest.stackportVersion },
        projects: [], instanceSize: fs.statSync(uploadFile()).size, findings, current, confirmName: name ?? "this instance",
        notCarried: manifest.components.filter((component) => !component.included).map((component) => component.description) };
    }
  } catch (error) {
    if (error instanceof RestoreRefused) throw new RestoreError(400, error.findings.map((finding) => finding.message).join(" "), "unverified");
    if (error instanceof ArchiveError) throw new RestoreError(400, error.message, "archive");
    throw error;
  }
  let manifest: FullManifest | null = null;
  const seen = new Map<string, { size: number; sha256: string }>();
  try {
    await readArchiveAsync(uploadFile(), passphrase, async (entry) => {
      if (!manifest) {
        if (entry.name !== FULL_MANIFEST) throw new RestoreError(400, "This is not a full backup (it does not start with full.json). An instance backup made by `stackport backup` is restored with `stackport restore` on the host.", "not-full");
        let parsed: unknown;
        try { parsed = JSON.parse((await readEntryBufferAsync(entry, MAX_MANIFEST)).toString("utf8")); } catch { throw new RestoreError(400, "The backup's manifest is damaged.", "corrupt"); }
        if (!validManifest(parsed)) throw new RestoreError(400, "The backup's manifest is incomplete or from a newer Stackport.", "corrupt");
        await ensureBackupSpace(restoreDir(), fs.statSync(uploadFile()).size + parsed.instance.size);
        manifest = parsed;
        return;
      }
      const wanted = [manifest.instance, ...manifest.projects].find((p) => p.name === entry.name);
      if (!wanted) throw new RestoreError(400, `The backup holds an entry its manifest does not list (${entry.name}).`, "corrupt");
      seen.set(entry.name, await writeEntryToAsync(entry, partsDir()));
    });
  } catch (error) {
    fs.rmSync(partsDir(), { recursive: true, force: true });
    if (error instanceof RestoreError) throw error;
    if (error instanceof ArchiveError) throw new RestoreError(400, error.message, "archive");
    throw error;
  }
  const full = manifest as FullManifest | null;
  if (!full) throw new RestoreError(400, "The backup is empty.", "corrupt");
  for (const part of [full.instance, ...full.projects]) {
    const got = seen.get(part.name);
    if (!got || got.size !== part.size || got.sha256 !== part.sha256) { fs.rmSync(partsDir(), { recursive: true, force: true }); throw new RestoreError(400, `${part.name} is missing or differs from what the manifest recorded: the backup is damaged.`, "corrupt"); }
  }
  try {
    for (const project of full.projects) {
      project.storageNotes ??= await legacyProjectStorageNotes(path.join(partsDir(), "parts", path.basename(project.name)), passphrase);
    }
  } catch {
    fs.rmSync(partsDir(), { recursive: true, force: true });
    throw new RestoreError(400, "Could not read the project storage information in this backup.", "corrupt");
  }
  // The instance part is a complete level-1 archive: it is verified the way `stackport restore` verifies one (checksums, schema, every stored secret decryptable).
  const checked = await verifyInWorker(path.join(partsDir(), "parts", "instance.spbackup"), passphrase, restoreDir());
  if (checked.findings.some((f) => f.level === "error")) { fs.rmSync(partsDir(), { recursive: true, force: true }); throw new RestoreError(400, checked.findings.filter((f) => f.level === "error").map((f) => f.message).join(" "), "unverified"); }
  // Keep the sealed upload until completion so a refreshed preview can be
  // verified again with its passphrase; the dashboard offers "Show it".
  fs.writeFileSync(path.join(restoreDir(), "inspected.json"), JSON.stringify({ previewId, manifest: full }), { mode: 0o600 });
  return {
    previewId,
    configurationOnly: false,
    source: { instance: full.source.instance, createdAt: full.createdAt, stackportVersion: full.stackportVersion },
    projects: full.projects.map((p) => ({ id: p.id, name: p.projectName, size: p.size, wasRunning: p.wasRunning, hostnames: p.hostnames.map((h) => h.domain) })),
    instanceSize: full.instance.size,
    findings: [...checked.findings, ...full.projects.flatMap((project) => (project.storageNotes ?? []).map((note): Finding => ({
      level: "warn", message: `${project.projectName}: ${note} The project will be restored paused for storage review.`,
    })))],
    current,
    notCarried: full.notCarried,
    confirmName: name ?? "this instance",
  };
}

// ── 2. restore the instance ────────────────────────────────────────────────

export interface RestorePlan {
  configurationOnly?: boolean;
  mode: RestoreMode;
  startedAt: string;
  source: { id: string; name: string };
  projects: (FullProject & { file: string; imported?: ImportProjectResult; completed?: boolean })[];
}

/** Keep verified imports across a failed deploy or process restart, without importing their data twice. */
function savePlan(plan: RestorePlan): void {
  const staged = `${planFile()}.tmp`;
  fs.writeFileSync(staged, JSON.stringify(plan), { mode: 0o600 });
  fs.renameSync(staged, planFile());
}

function readInspected(previewId: string) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(restoreDir(), "inspected.json"), "utf8")) as { previewId?: string; manifest: unknown; configuration?: { instance: FullManifest["source"]["instance"] } };
    if (previewId && value.previewId === previewId) {
      if (validManifest(value.manifest)) return { source: value.manifest.source.instance, projects: value.manifest.projects, configurationOnly: false };
      if (value.configuration?.instance) return { source: value.configuration.instance, projects: [], configurationOnly: true };
    }
  } catch { /* below */ }
  throw new RestoreError(409, "The restore preview has changed. Recheck the staged backup before confirming.", "stale-preview");
}

function validateRestorePassphrase(passphrase: string): void {
  if (typeof passphrase !== "string" || !passphrase || passphrase.includes("\0")) throw new RestoreError(400, "Enter a valid archive passphrase.", "bad-passphrase");
}

/** Replaces this instance with the backup's. The host does it: this process is stopped and replaced, and comes back as the restored instance. */
export async function confirmFull(input: { previewId: string; passphrase: string; mode: RestoreMode; confirm: string }, db: Database.Database = getDatabase()): Promise<{ launched: true }> {
  if (input.mode !== "recover" && input.mode !== "clone") throw new RestoreError(400, "Choose recover (the same instance, on a new host) or clone (a new instance).", "bad-mode");
  validateRestorePassphrase(input.passphrase);
  const name = (db.prepare("SELECT value FROM app_meta WHERE key = ?").get(INSTANCE_NAME_KEY) as { value: string } | undefined)?.value ?? "this instance";
  if (input.confirm !== name) throw new RestoreError(400, `Type the name of this instance (${name}) to confirm that it will be replaced.`, "not-confirmed");
  const plan = await withRestoreInput(async () => {
    const manifest = readInspected(input.previewId);
    try { await readArchiveAsync(uploadFile(), input.passphrase, async () => "stop"); }
    catch (error) {
      if (error instanceof ArchiveError) throw new RestoreError(400, error.message, "archive");
      throw error;
    }
    if (db.prepare("SELECT 1 FROM full_backups WHERE state = 'running' OR quiesced_json <> '{}'").get()
      || db.prepare("SELECT 1 FROM scheduled_backup_runs WHERE archive_state IN ('queued', 'running')").get()) {
      throw new RestoreError(409, "A backup is running or a project is awaiting backup recovery.", "busy");
    }
    const prepared: RestorePlan = { mode: input.mode, startedAt: new Date().toISOString(), source: manifest.source, configurationOnly: manifest.configurationOnly,
      projects: [...manifest.projects].sort((a, b) => a.id - b.id).map((p) => ({ ...p, file: path.basename(p.name) })) };
    savePlan(prepared);
    launchingHost = true;
    return prepared;
  });
  try {
    fs.writeFileSync(passphraseFile(), input.passphrase, { mode: 0o600 });
    const archive = plan.configurationOnly ? "upload.spbackup" : "parts/parts/instance.spbackup";
    await restoreDeps.launchHostRestore(path.posix.join(hostRestoreDir(), archive), input.mode, path.posix.join(hostRestoreDir(), ".passphrase"));
  } catch (error) {
    fs.rmSync(planFile(), { force: true });
    fs.rmSync(passphraseFile(), { force: true });
    logger.error({ error: error instanceof Error ? error.message : String(error) }, "full-restore.launch-failed");
    throw new RestoreError(500, "The host restore could not be started. Check that Docker is reachable and the host CLI is installed.", "launch");
  } finally { launchingHost = false; }
  auditLog("system", "full-restore.started", plan.source.name, "ok", { mode: plan.mode, projects: plan.projects.length });
  return { launched: true };
}

// ── 3. bring the projects back ─────────────────────────────────────────────

export interface ProjectOutcome { id: number; name: string; state: "waiting" | "importing" | "starting" | "done" | "failed"; message: string | null }
export interface FinishView { running: boolean; mode: RestoreMode; outcomes: ProjectOutcome[]; finished: boolean }

let job: { running: boolean; outcomes: ProjectOutcome[]; finished: boolean; mode: RestoreMode } | null = null;

export function readPlan(): RestorePlan | null {
  try { return JSON.parse(fs.readFileSync(planFile(), "utf8")) as RestorePlan; } catch { return null; }
}

/** Where a restore stands: the host's part (while this instance is being replaced) and the projects still to bring back. */
export async function restoreStatus(): Promise<{ plan: RestorePlan | null; host: Awaited<ReturnType<typeof restoreDeps.hostRestoreStatus>>; finish: FinishView | null; preview: boolean }> {
  const plan = readPlan();
  const host = launchingHost ? { state: "running" as const, output: "" }
    : plan ? await restoreDeps.hostRestoreStatus() : { state: "none" as const, output: "" };
  if (plan?.configurationOnly && host.state === "done" && readPlan()?.startedAt === plan.startedAt) {
    job = { running: false, mode: plan.mode, outcomes: [], finished: true };
    fs.rmSync(restoreDir(), { recursive: true, force: true });
    return { plan: null, host, finish: job, preview: false };
  }
  const preview = !plan && fs.existsSync(uploadFile());
  return { plan, host, finish: job, preview };
}

/** Gives up on a restore that has not replaced anything yet, or whose projects the admin no longer wants brought back. */
export function cancelRestore(): void {
  if (stagingInput || launchingHost) throw new RestoreError(409, "Wait for the current restore operation.", "busy");
  if (job?.running) throw new RestoreError(409, "Projects are being restored; wait for it to finish.", "busy");
  fs.rmSync(restoreDir(), { recursive: true, force: true });
  job = null;
}

/** Imports the projects of the plan, one after another; a failure in one does not stop the others. */
export async function finishProjects(passphrase: string, db: Database.Database = getDatabase()): Promise<FinishView> {
  const plan = readPlan();
  if (!plan) throw new RestoreError(409, "There is no restore waiting for its projects.", "no-plan");
  if (job?.running) throw new RestoreError(409, "Projects are already being restored.", "busy");
  if (typeof passphrase !== "string" || !passphrase) throw new RestoreError(400, "The passphrase is required.", "bad-passphrase");
  const engine = await restoreDeps.engine();
  if (!engine && plan.projects.length) throw new RestoreError(503, "Restoring project data needs Docker; Docker is not reachable from here.", "needs-helper");
  job = { running: true, finished: false, mode: plan.mode, outcomes: plan.projects.map((p) => ({ id: p.id, name: p.projectName, state: "waiting", message: null })) };
  const current = job;
  void (async () => {
    const sslToIssue: { projectId: number; domain: string }[] = [];
    for (const project of plan.projects) {
      const outcome = current.outcomes.find((o) => o.id === project.id) as ProjectOutcome;
      const file = path.join(partsDir(), "parts", project.file);
      try {
        outcome.state = "importing";
        const secondary = project.secondaryInstance;
        const parent = secondary ? plan.projects.find((candidate) => candidate.id === secondary.primaryId) : undefined;
        if (secondary && !parent?.completed) throw new Error("Restore the project's primary instance before its additional instances.");
        const intoProjectId = secondary && parent?.imported ? getInstance(parent.imported.instanceId)?.projectId : undefined;
        if (secondary && intoProjectId === undefined) throw new Error("The restored primary instance is missing.");
        if (!project.imported && !fs.existsSync(file)) throw new Error("The project's archive is missing; it has not been restored.");
        const result = project.imported ?? await importProject({
          archivePath: file, passphrase, ...(secondary ? { intoProjectId } : { name: project.projectName }), engine, requireVerified: true, allowRawNginx: true, accessGroup: "preserve", db,
          // The same hostnames as on the source, without TLS until a certificate exists here.
          domains: project.hostnames.map((h) => ({ domain: h.domain, from: h.domain, useSsl: false })),
        });
        if (!project.imported) {
          project.imported = result;
          savePlan(plan);
        }
        if (!secondary && getInstance(result.instanceId)?.name !== project.projectName) throw new Error("The previously imported project is missing or was renamed; it cannot be resumed automatically.");
        for (const domain of result.sslHostnames) sslToIssue.push({ projectId: result.instanceId, domain });
        if (project.completed) { outcome.state = "done"; outcome.message = "Already restored."; continue; }
        if (secondary && parent?.imported) {
          const child = getInstance(result.instanceId);
          if (!child?.desiredBranch) throw new Error("The restored instance has no branch.");
          db.transaction(() => {
            db.prepare("UPDATE project_instances SET env_mode = ?, comment_on_pull_request = ? WHERE id = ?")
              .run(secondary.envMode, secondary.commentOnPullRequest ? 1 : 0, child.id);
            if (secondary.envMode === "shared_primary") db.prepare("DELETE FROM project_env_files WHERE instance_id = ?").run(child.id);
            if (plan.mode === "clone" || !project.wasRunning || project.paused || project.storageNotes?.length) {
              const markTls = db.prepare("UPDATE project_domains SET use_ssl = 1 WHERE instance_id = ? AND domain = ?");
              for (const domain of result.sslHostnames) markTls.run(child.id, domain);
            }
          }).immediate();
        }
        applyAuth(result.instanceId, project, db);
        const notes = [...result.warnings];
        const certificatesPending = certificateRestoreSuggestions(result.instanceId, db).length > 0;
        // A recovered project that was running is started again; a clone, and anything that was stopped or paused, stays as it is.
        if (plan.mode === "recover" && project.wasRunning && !project.paused && !project.storageNotes?.length && !certificatesPending) {
          outcome.state = "starting";
          db.prepare("UPDATE project_instances SET paused = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), result.instanceId);
          const deployed = await restoreDeps.deploy(result.instanceId, result.deployedBranch, result.deployedCommit).catch((error: unknown) => ({ ok: false, output: error instanceof Error ? error.message : String(error) }));
          if (!deployed.ok) {
            db.prepare("UPDATE project_instances SET paused = 1 WHERE id = ?").run(result.instanceId);
            throw new Error(`It did not start: ${deployed.output.slice(-300)}. Its verified data is kept; retry restoring the projects.`);
          }
          const started = getInstance(result.instanceId);
          if (started && deployed.ok) healthChecker.schedule(started);
        } else {
          db.prepare("UPDATE project_instances SET paused = 1 WHERE id = ?").run(result.instanceId);
          notes.push(certificatesPending ? "Restored paused for managed certificate review." : project.storageNotes?.length ? "Restored paused for storage review." : plan.mode === "clone" ? "Restored paused (a clone)." : "Restored paused, as it was.", ...(project.storageNotes ?? []));
        }
        project.completed = true;
        savePlan(plan);
        fs.rmSync(file, { force: true });
        outcome.state = "done";
        outcome.message = notes.join(" ") || null;
        auditLog("system", "full-restore.project", project.projectName, "ok", { projectId: result.instanceId });
      } catch (error) {
        outcome.state = "failed";
        outcome.message = error instanceof Error ? error.message : String(error);
        auditLog("system", "full-restore.project", project.projectName, "fail", { error: outcome.message });
      }
    }
    try { await restoreDeps.publish(); } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const outcome of current.outcomes) {
        if (outcome.state === "done") { outcome.state = "failed"; outcome.message = `Data restored, but routing failed: ${message}. Retry restoring the projects.`; }
      }
      logger.warn({ error: message }, "full-restore.nginx-failed");
    }
    for (const { projectId, domain } of plan.mode === "recover" ? sslToIssue : []) {
      const result = await restoreDeps.issueSsl(projectId, domain).catch((error: unknown) => ({ ok: false, output: error instanceof Error ? error.message : String(error) }));
      const owner = current.outcomes.find((o) => o.name === getInstance(projectId)?.name);
      if (owner) owner.message = `${owner.message ? `${owner.message} ` : ""}${domain}: ${result.ok ? "TLS certificate issued." : "no TLS certificate yet (point its DNS here, then issue it from the project's domain settings)."}`;
    }
    current.running = false;
    current.finished = true;
    // Everything came back: the plan and the leftovers go. A failure keeps them, so the admin can try again with the same passphrase.
    if (current.outcomes.every((o) => o.state === "done")) { fs.rmSync(restoreDir(), { recursive: true, force: true }); }
  })().catch((error: unknown) => { current.running = false; logger.error({ error: error instanceof Error ? error.message : String(error) }, "full-restore.finish-crashed"); });
  return { ...current };
}

/** The credentials and App binding the project had, where this instance has them under the same ids (the instance backup carries both). */
function applyAuth(projectId: number, project: FullProject, db: Database.Database): void {
  const hasCredential = (id: number | null): id is number => id !== null && !!db.prepare("SELECT 1 FROM credentials WHERE id = ?").get(id);
  const credential = hasCredential(project.auth.credentialId) ? project.auth.credentialId : null;
  const github = hasCredential(project.auth.githubCredentialId) ? project.auth.githubCredentialId : null;
  db.prepare("UPDATE projects SET credential_id = ?, github_credential_id = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(credential, github, projectId);
  if (project.auth.mode === "app" && project.auth.installationId !== null && project.auth.repositoryId !== null) {
    const installed = db.prepare("SELECT 1 FROM github_app_installations WHERE installation_id = ?").get(project.auth.installationId);
    if (installed) db.prepare("UPDATE projects SET github_auth_mode = 'app', github_installation_id = ?, github_repository_id = ? WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").run(project.auth.installationId, project.auth.repositoryId, projectId);
  }
}
