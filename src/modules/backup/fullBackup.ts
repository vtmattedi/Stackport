/* eslint-disable security/detect-non-literal-fs-filename -- paths are Stackport's own data directory and names it generated. */
import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { getDatabase } from "../../config/database";
import { config } from "../../config/env";
import { FULL_BACKUP_MAX_UPLOAD_BYTES } from "../../shared/backupLimits";
import { auditLog, logger } from "../../shared/logger";
import { rebasePath } from "../../shared/hostPath";
import { actionRegistry, projectRepoKey } from "../actions/registry";
import { healthChecker } from "../deployments/health";
import { composeProject } from "../deployments/operations";
import { getInstance } from "../projects/instances";
import { currentVolumeRoots, managedVolumesRoot } from "../deployments/compose/managedVolumes";
import { expectedComposeProjectName } from "../projects/workspace";
import { packageVersion } from "../maintenance/version";
import { backupWriteGuard, backupsDir, ensureBackupSpace, restorePlanExists, scheduledBackupFile, scheduledBackupsDir, sha256Backup } from "./backupFiles";
export { backupsDir } from "./backupFiles";
import { fullBackupInWorker, type ProjectBackupPart, type ProjectCopy } from "./backupWorkers";
import { ensureInstanceIdentity } from "./instance";
import { LATEST_SCHEMA_VERSION } from "./manifest";
import { exportProject, type SourceHostname } from "./projectArchive";
import { DUMP_DIRECTORY, projectBackupSettings, type ProjectBackupSettings } from "./projectBackupSettings";
import { DockerVolumeEngine, reconcileBackupHelpers, type FullBackupVolumeEngine, type MountedVolume } from "./volumeEngine";

/**
 * A full backup: this instance's settings and secrets (level 1) and every project with its data (level 3), in ONE sealed file that another Stackport can
 * restore from its dashboard. Inside it, `full.json` comes first and says what the parts are; each part is itself a sealed archive made with the same passphrase,
 * so a part can be checked and used on its own.
 *
 * Projects are copied one at a time, each the way its copy mode says (projectBackupSettings.ts). The default is a snapshot: the project keeps running and is
 * paused only for a short catch-up copy, so its volumes are archived as they were at one moment. A project is stopped only when its owner chose that. Before
 * a project is paused or stopped its original state is recorded, so a restart gives it back.
 */

export const FULL_FORMAT = 1;
export const FULL_MANIFEST = "full.json";
export const INSTANCE_PART = "parts/instance.spbackup";

export interface FullPart { name: string; size: number; sha256: string }
/** How the source reached GitHub for a project: the instance backup carries the credentials and the App's installations under their ids, so the binding is restored by id. */
export interface FullProjectAuth { credentialId: number | null; githubCredentialId: number | null; mode: string | null; installationId: number | null; repositoryId: number | null }
export interface FullProject extends FullPart {
  /** Present on a secondary instance: the primary instance of its project, which is restored first. */
  secondaryInstance?: { primaryId: number; envMode: "independent" | "shared_primary"; commentOnPullRequest: boolean };
  storageNotes?: string[];
  id: number; projectName: string; wasRunning: boolean; paused: boolean; digest: string; hostnames: SourceHostname[]; auth: FullProjectAuth;
}
export interface FullManifest {
  kind: "full"; format: number; createdAt: string; stackportVersion: string; schemaVersion: number;
  source: { instance: { id: string; name: string } };
  instance: FullPart;
  projects: FullProject[];
  /** Projects the run could not copy. The rest of the archive is still complete and verified. */
  skippedProjects?: { id: number; projectName: string; error: string }[];
  notCarried: string[];
}

export type FullState = "running" | "done" | "failed";
export interface FullStep { at: string; text: string }
export interface FullView { id: string; state: FullState; steps: FullStep[]; file: string | null; size: number | null; error: string | null; warning: string | null; createdAt: string }

interface Row { id: string; state: FullState; steps_json: string; quiesced_json: string; file: string | null; size: number | null; error: string | null; warning: string | null; created_at: string; updated_at: string; scheduled: number; cleanup_pending: number }
/** A project as it was before its copy. `frozenIds`: the containers a snapshot paused, which are resumed rather than started. */
interface Original { wasRunning: boolean; paused: boolean; containerIds?: string[]; frozenIds?: string[] }

/** What this module calls out to, so a test can stand in for Docker. */
export const fullDeps = {
  engine: (): Promise<FullBackupVolumeEngine | null> => DockerVolumeEngine.create(),
  // Backups interrupted on older versions used Compose down and recorded no container IDs.
  recoverLegacy: (id: number): Promise<{ ok: boolean; output: string }> => composeProject(id),
};

const now = (): string => new Date().toISOString();
const workDir = (id: string): string => path.join(backupsDir(), `.full-${id}`);
const ID_RE = /^[0-9a-f-]{36}$/;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** Jobs this process is running: a row marked running that is not here was cut short by a restart. */
const inFlight = new Set<string>();
const jobs = new Map<string, { controller: AbortController; done: Promise<void> }>();

function row(id: string, db: Database.Database): Row | null {
  return ID_RE.test(id) ? ((db.prepare("SELECT * FROM full_backups WHERE id = ?").get(id) as Row | undefined) ?? null) : null;
}

function view(r: Row): FullView {
  return { id: r.id, state: r.state, steps: JSON.parse(r.steps_json) as FullStep[], file: r.state === "done" ? r.file : null, size: r.size, error: r.error, warning: r.warning ?? null, createdAt: r.created_at };
}

function step(id: string, text: string, db: Database.Database): void {
  const r = row(id, db);
  if (!r) return;
  const steps = [...(JSON.parse(r.steps_json) as FullStep[]), { at: now(), text }];
  db.prepare("UPDATE full_backups SET steps_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(steps), now(), id);
}


/** Gives a project back as it was recorded. */
async function giveBack(projectId: number, original: Original, engine: FullBackupVolumeEngine | null, db: Database.Database): Promise<string | null> {
  const project = getInstance(projectId);
  if (!project) return null;
  try {
    if (original.frozenIds) {
      if (!engine?.unpauseContainers) return `${project.name} could not be resumed: Docker is unavailable.`;
      await engine.unpauseContainers(original.frozenIds);
      return null;
    }
    if (original.wasRunning) {
      const composeName = expectedComposeProjectName(project);
      if (original.containerIds) {
        if (!engine) return `${project.name} could not be restored: Docker is unavailable.`;
        const running = new Set(await engine.runningContainerIds(composeName));
        const stopped = original.containerIds.filter((id) => !running.has(id));
        if (stopped.length) await engine.startContainers(stopped);
        const restored = new Set(await engine.runningContainerIds(composeName));
        if (original.containerIds.some((id) => !restored.has(id))) return `${project.name} could not be restored: some original containers are still stopped.`;
        return null;
      }
      // Compose refuses paused projects. Keep the action slot while temporarily
      // clearing the backup's pause, including for projects originally paused.
      db.prepare("UPDATE project_instances SET paused = 0, updated_at = ? WHERE id = ?").run(now(), projectId);
      const started = await fullDeps.recoverLegacy(projectId);
      if (!started.ok) return `${project.name} could not be started again: ${started.output.slice(-300)}`;
      if (engine && !(await engine.runningContainers(expectedComposeProjectName(project))).length) return `${project.name} was started again but has no running containers.`;
    }
    return null;
  } catch (error) {
    return `${project.name} could not be restored: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    db.prepare("UPDATE project_instances SET paused = ?, updated_at = ? WHERE id = ?").run(original.paused ? 1 : 0, now(), projectId);
    const restored = getInstance(projectId);
    if (restored) healthChecker.schedule(restored);
  }
}

/** Runs the project's dump command and keeps its output in the project's managed data directory, which the copy that follows carries. */
async function writeDump(project: { id: number; name: string }, settings: ProjectBackupSettings, composeName: string, engine: FullBackupVolumeEngine | null, signal: AbortSignal): Promise<void> {
  const { dumpService: service, dumpCommand: command } = settings;
  if (!service || !command) throw new Error(`${project.name} is set to dump before its backup, but has no dump service or command.`);
  if (!engine?.dumpToFile) throw new Error(`${project.name}'s dump needs Docker, which is not reachable from here.`);
  const root = managedVolumesRoot(currentVolumeRoots(), project.id).container;
  const dir = path.join(root, DUMP_DIRECTORY);
  await fs.promises.mkdir(root, { recursive: true });
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${service}.dump`);
  const partial = `${file}.partial`;
  signal.throwIfAborted();
  try {
    await engine.dumpToFile(composeName, service, command, partial, backupWriteGuard(dir));
    signal.throwIfAborted();
    await fs.promises.rename(partial, file);
  } catch (error) {
    await fs.promises.rm(partial, { force: true });
    throw new Error(`The dump command for ${project.name} (service ${service}) failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function setQuiesced(id: string, quiesced: Record<string, Original>, db: Database.Database): void {
  db.prepare("UPDATE full_backups SET quiesced_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(quiesced), now(), id);
}

async function removeVerificationTrees(work: string, engine: FullBackupVolumeEngine): Promise<void> {
  if (!fs.existsSync(work)) return;
  const { containerDataRoot, hostDataRoot } = currentVolumeRoots();
  // Staged extraction can leave files with the workload's ownership after a crash.
  for (const dir of await fs.promises.readdir(work, { withFileTypes: true })) {
    if (!dir.isDirectory() || !dir.name.startsWith(".project-export-")) continue;
    const staging = path.join(work, dir.name);
    for (const entry of await fs.promises.readdir(staging, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("verify-")) continue;
      await engine.remove({ kind: "bind", hostPath: rebasePath(path.join(staging, entry.name), containerDataRoot, hostDataRoot) });
    }
  }
}

async function cleanupFullBackup(id: string, files: string[], verificationEngine: FullBackupVolumeEngine | null): Promise<boolean> {
  const work = workDir(id);
  const removeWork = () => fs.promises.rm(work, { recursive: true, force: true });
  const staging = removeWork().catch(async (error: unknown) => {
    if (!verificationEngine) throw error;
    await removeVerificationTrees(work, verificationEngine);
    await removeWork();
  });
  const results = await Promise.allSettled([staging, ...files.map((file) => fs.promises.rm(file, { force: true }))]);
  for (const result of results) if (result.status === "rejected") logger.warn({ id, err: result.reason }, "full-backup.staging-cleanup-failed");
  return results.every((result) => result.status === "fulfilled");
}

async function interruptedFiles(r: Row, db: Database.Database): Promise<string[]> {
  // A scheduled row names its own file: a full archive, or one project's archive for a project schedule.
  const final = r.scheduled ? (r.file && r.file === path.basename(r.file) ? path.join(scheduledBackupsDir(), r.file) : scheduledBackupFile("full", r.id))
    : r.file && r.file === path.basename(r.file) ? path.join(backupsDir(), r.file) : null;
  if (final) return r.state === "done" ? [`${final}.partial`] : [`${final}.partial`, final];
  if (r.state === "done" || !fs.existsSync(backupsDir())) return [];

  // Older interrupted manual runs recorded their filename only after publication.
  const suffix = `-${r.id.slice(0, 8)}.spbackup`;
  const claimed = db.prepare("SELECT 1 FROM full_backups WHERE scheduled = 0 AND file = ?");
  const entries = await fs.promises.readdir(backupsDir());
  return entries.filter((file) => {
    const name = file.replace(/\.partial$/, "");
    return /^stackport-full-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-[0-9a-f]{8}\.spbackup$/.test(name)
      && name.endsWith(suffix) && !claimed.get(name);
  }).map((file) => path.join(backupsDir(), file));
}

function primaryInstanceOf(projectId: number, db: Database.Database = getDatabase()): number {
  return (db.prepare("SELECT primary_instance_id AS id FROM projects WHERE id = ?").get(projectId) as { id: number }).id;
}

function authOf(projectId: number, db: Database.Database): FullProjectAuth {
  const r = db.prepare("SELECT credential_id, github_credential_id, github_auth_mode, github_installation_id, github_repository_id FROM projects WHERE id = (SELECT project_id FROM project_instances WHERE id = ?)").get(projectId) as
    { credential_id: number | null; github_credential_id: number | null; github_auth_mode: string | null; github_installation_id: number | null; github_repository_id: number | null };
  return { credentialId: r.credential_id, githubCredentialId: r.github_credential_id, mode: r.github_auth_mode, installationId: r.github_installation_id, repositoryId: r.github_repository_id };
}

export class FullBackupError extends Error {
  constructor(readonly status: number, message: string, readonly code = "full-backup") { super(message); }
}

/**
 * A scheduled run. With `project`, only that project is copied and its own archive is published at `project.file`, with no instance part:
 * this is how a project's own backup schedule runs, so it gets the same copy modes, action slot and crash recovery as a full backup.
 */
interface ScheduledFullBackup { id: string; windowEndsAt: number | null; project?: { id: number; file: string } }

/** Stops the whole run: the remaining projects are not copied. Any other failure of a scheduled full run skips only that project. */
class StopRun extends Error {}

function assertFullBackupAvailable(db: Database.Database, id: string): void {
  if (restorePlanExists()) throw new FullBackupError(409, "A restore is in progress.", "busy");
  if (db.prepare("SELECT 1 FROM full_backups WHERE state = 'running'").get()) throw new FullBackupError(409, "A full backup is already running.", "busy");
  if (db.prepare("SELECT 1 FROM full_backups WHERE quiesced_json <> '{}'").get()) throw new FullBackupError(409, "A previous backup still has projects awaiting recovery.", "busy");
  if (db.prepare("SELECT 1 FROM scheduled_backup_runs WHERE archive_state IN ('queued', 'running') AND id <> ?").get(id)) {
    throw new FullBackupError(409, "A scheduled backup is already queued or running.", "busy");
  }
}

/** Starts a full backup and returns at once; the job reports through `getFullBackup`. The passphrase is held in memory for the job only. */
export async function startFullBackup(passphrase: string, db: Database.Database = getDatabase(), scheduled?: ScheduledFullBackup): Promise<FullView> {
  if (typeof passphrase !== "string" || passphrase.length < 12) throw new FullBackupError(400, "Use a passphrase of at least 12 characters.", "bad-passphrase");
  const id = scheduled?.id ?? randomUUID();
  assertFullBackupAvailable(db, id);
  const engine = await fullDeps.engine();
  const projects = scheduled?.project ? db.prepare("SELECT id FROM project_instances WHERE id = ?").all(scheduled.project.id) as { id: number }[]
    : db.prepare("SELECT id FROM project_instances ORDER BY id").all() as { id: number }[];
  if (scheduled?.project && !projects.length) throw new FullBackupError(404, "The project no longer exists.", "not-found");
  if (!engine && projects.length) throw new FullBackupError(503, "A full backup needs Docker (the privileged helper reads each project's data); Docker is not reachable from here.", "needs-helper");
  const createdAt = now();
  const final = scheduled?.project ? scheduled.project.file : scheduled ? scheduledBackupFile("full", id)
    : path.join(backupsDir(), `stackport-full-${createdAt.slice(0, 19).replace(/:/g, "-")}-${id}.spbackup`);
  db.transaction(() => {
    assertFullBackupAvailable(db, id);
    db.prepare("INSERT INTO full_backups (id, state, file, created_at, updated_at, scheduled, cleanup_pending) VALUES (?, 'running', ?, ?, ?, ?, 1)")
      .run(id, path.basename(final), createdAt, createdAt, scheduled ? 1 : 0);
  }).immediate();
  auditLog("system", scheduled?.project ? "project-backup.started" : "full-backup.started", id, "ok", { projects: projects.length, ...(scheduled?.project ? { projectId: scheduled.project.id } : {}) });
  inFlight.add(id);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6 * 60 * 60 * 1000)]);
  const done = run(id, final, passphrase, engine, db, signal, scheduled)
    .catch((error: unknown) => logger.error({ id, error: error instanceof Error ? error.message : String(error) }, "full-backup.crashed"))
    .finally(() => { inFlight.delete(id); jobs.delete(id); });
  jobs.set(id, { controller, done });
  return view(row(id, db) as Row);
}

export function cancelFullBackup(id: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  job.controller.abort(new Error("The full backup was cancelled."));
  return true;
}

export async function stopFullBackups(): Promise<void> {
  const running = [...jobs.values()];
  for (const job of running) job.controller.abort(new Error("Stackport is shutting down."));
  await Promise.allSettled(running.map(({ done }) => done));
}

async function run(id: string, final: string, passphrase: string, engine: FullBackupVolumeEngine | null, db: Database.Database, signal: AbortSignal, scheduled?: ScheduledFullBackup): Promise<void> {
  const dir = workDir(id);
  const quiesced: Record<string, Original> = {};
  const problems: string[] = [];
  const recoveryAttempted = new Set<number>();
  const partial = `${final}.partial`;
  let finished: { size: number; count: number } | undefined;
  let failure: string | undefined;
  const only = scheduled?.project;
  const skipped: NonNullable<FullManifest["skippedProjects"]> = [];
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const checkWrite = scheduled ? backupWriteGuard(dir) : undefined;
    const instancePath = path.join(dir, "instance.spbackup");
    let instance: FullPart | undefined;
    if (!only) {
      step(id, "Backing up this instance's settings and secrets", db);
      await fullBackupInWorker({ kind: "instance", file: instancePath, database: db.name, passphrase, guard: !!scheduled,
        scriptsDir: config.scriptsDir, deployRoot: config.deployRoot }, signal);
      instance = { name: INSTANCE_PART, size: fs.statSync(instancePath).size, sha256: await sha256Backup(instancePath, signal) };
    }

    const projects: FullProject[] = [];
    const rows = (only ? db.prepare("SELECT id, name FROM project_instances WHERE id = ?").all(only.id)
      : db.prepare("SELECT id, name FROM project_instances ORDER BY id").all()) as { id: number; name: string }[];
    for (const [index, entry] of rows.entries()) {
      signal.throwIfAborted();
      const project = getInstance(entry.id);
      if (!project) continue;
      const partPath = path.join(dir, `project-${project.id}.spbackup`);
      try {
        const settings = projectBackupSettings(db, project.id);
        /** Copies the project's data: as it is when it is not running, online (`verified`, `live`), or from a snapshot that pauses `freezeIds` briefly. */
        const copyProject = async (mountedVolumes: MountedVolume[], copy: ProjectCopy, freezeIds: string[] = []) => {
          signal.throwIfAborted();
          const online = copy === "verified" || copy === "live";
          if (!(engine instanceof DockerVolumeEngine)) {
            const snapshot = copy === "snapshot" ? { freeze: () => engine?.pauseContainers?.(freezeIds) ?? Promise.resolve(), thaw: () => engine?.unpauseContainers?.(freezeIds) ?? Promise.resolve() } : undefined;
            return exportProject({ projectId: project.id, outPath: partPath, passphrase, engine, db, mountedVolumes, checkWrite, allowRunning: online, verifyOnlineCopy: online, acceptOnlineChanges: copy === "live", snapshot });
          }
          try {
            const manifest = await fullBackupInWorker({ kind: "project", file: partPath, database: db.name, passphrase, guard: !!scheduled,
              image: engine.image, operation: id, projectId: project.id, copy, freezeIds, mountedVolumes, roots: currentVolumeRoots(), deployRoot: config.deployRoot }, signal);
            if (!manifest) throw new Error("The project backup worker returned no manifest.");
            return manifest;
          } catch (error) {
            try {
              await reconcileBackupHelpers(id);
            } catch (cleanup) {
              // Helpers may still hold volumes: copying more projects now is not safe.
              throw new StopRun(`${String(error)}. Docker backup cleanup failed: ${String(cleanup)}`);
            }
            throw error;
          }
        };
        let original: Original | undefined;
        // The project's action slot is held while it is copied, so nothing deploys, restarts or deletes it meanwhile.
        const manifest = await new Promise<ProjectBackupPart>((resolve, reject) => {
          const slot = actionRegistry.tryStart(projectRepoKey(project.id), "backup", { projectId: project.id, triggeredBy: "backup" }, async () => {
            try {
              if (scheduled?.windowEndsAt && Date.now() >= scheduled.windowEndsAt) throw new StopRun("The backup window ended before all projects could be copied.");
              if (scheduled) await ensureBackupSpace(dir).catch((error: unknown) => { throw new StopRun(error instanceof Error ? error.message : String(error)); });
              const composeName = expectedComposeProjectName(project);
              const containerIds = engine ? await engine.runningContainerIds(composeName) : [];
              signal.throwIfAborted();
              const mountedVolumes = engine ? await engine.mountedVolumes(composeName) : [];
              signal.throwIfAborted();
              original = { wasRunning: containerIds.length > 0, paused: getInstance(project.id)?.paused ?? project.paused, containerIds };
              const label = `Project ${index + 1} of ${rows.length}: ${project.name}`;
              if (!original.wasRunning) {
                step(id, label, db);
                resolve(await copyProject(mountedVolumes, "stopped"));
                return { ok: true, output: "backed up" };
              }
              // A running project is copied the way its copy mode says, for manual and scheduled runs alike. Only "stop" (the owner's own choice) stops it.
              const mode = settings.copyMode;
              if (mode === "verified" || mode === "live") {
                step(id, `${label} (${mode === "verified" ? "online copy" : "online copy, changes accepted"})`, db);
                resolve(await copyProject(mountedVolumes, mode));
                return { ok: true, output: "backed up online" };
              }
              if (mode === "dump") {
                step(id, `${label} (dumping ${settings.dumpService ?? "the database"})`, db);
                await writeDump(project, settings, composeName, engine, signal);
              }
              const snapshot = mode !== "stop";
              // A snapshot pauses only what is running and not already paused, and resumes exactly that.
              const freezeIds = snapshot ? (engine?.unpausedContainerIds ? await engine.unpausedContainerIds(composeName) : containerIds) : [];
              step(id, snapshot ? `${label} (snapshot; it keeps running)` : `${label} (stopped while it is copied, as its copy mode asks)`, db);
              let manifest: ProjectBackupPart | undefined;
              let copyError: unknown;
              if (snapshot) original = { ...original, frozenIds: freezeIds };
              try {
                quiesced[String(project.id)] = original;
                setQuiesced(id, quiesced, db); // recorded before anything is touched: a restart now gives the project back
                healthChecker.unschedule(project.id);
                if (snapshot) manifest = await copyProject(mountedVolumes, "snapshot", freezeIds);
                else {
                  db.prepare("UPDATE project_instances SET paused = 1, updated_at = ? WHERE id = ?").run(now(), project.id);
                  if (engine && containerIds.length) {
                    await engine.stopContainers(containerIds, signal);
                    if ((await engine.runningContainerIds(composeName)).length) throw new Error(`${project.name} still has running containers after it was stopped.`);
                  }
                  manifest = await copyProject(mountedVolumes, "stopped");
                }
              } catch (error) {
                copyError = error;
              }
              recoveryAttempted.add(project.id);
              const problem = await giveBack(project.id, original, engine, db);
              if (!problem) {
                delete quiesced[String(project.id)];
                setQuiesced(id, quiesced, db);
              }
              // A project left stopped or paused ends the run: nothing else is touched until the monitor gives it back.
              if (problem) throw new StopRun([copyError instanceof Error ? copyError.message : copyError ? String(copyError) : null, problem].filter(Boolean).join(" "));
              if (copyError) throw copyError;
              if (!manifest) throw new Error(`${project.name} was not archived.`);
              if (manifest.snapshotPausedMs !== undefined) step(id, `${project.name} was paused for ${(manifest.snapshotPausedMs / 1000).toFixed(1)} s while its snapshot was finished.`, db);
              // Do not advance or report success until this project's recovery ends.
              resolve(manifest);
              return { ok: true, output: "backed up" };
            } catch (error) {
              reject(error);
              return { ok: false, output: error instanceof Error ? error.message : String(error) };
            }
          });
          if (!slot) reject(new Error(`${project.name} is busy with another action; try again when it has finished.`));
        });
        if (!original) throw new Error("The project's original state was not recorded.");
        projects.push({
          name: `parts/project-${project.id}.spbackup`, size: fs.statSync(partPath).size, sha256: await sha256Backup(partPath, signal),
          id: project.id, projectName: project.name, wasRunning: original.wasRunning, paused: original.paused, digest: manifest.digest, hostnames: manifest.hostnames, auth: authOf(project.id, db),
          storageNotes: [
            // A snapshot is one consistent moment, like a stopped copy, so it does not hold the project back for review on restore (the import still says how it was made).
            ...(manifest.content.volumes ?? []).flatMap((volume) => volume.attached ? [`Docker volume ${volume.attached.path ? `mounted at ${volume.attached.path}${volume.attached.service ? ` in service ${volume.attached.service}` : ""}` : volume.attached.sourceName ?? volume.key} is not a Compose volume of the project. It is restored as "${volume.key}"; mount it in the Compose file before starting the restored project.`] : []),
            ...(manifest.onlineCopy && manifest.content.volumes?.length ? [manifest.onlineChangesAccepted
              ? "Project volumes were copied while the project was running, and changes made during the copy were accepted. A database may need its own recovery: if the project has a dump in its .stackport-dumps directory, restore from it."
              : "Project volumes were copied online and the staged files were verified. Check application data consistency before starting the restored project."] : []),
            ...(manifest.content.volumes ?? []).flatMap((volume) => volume.nameSuffix === undefined ? [] :
              [`Volume "${volume.key}" is restored with the new project's Compose prefix and suffix "_${volume.nameSuffix}". If its Compose file uses a literal name, update it to the restored volume's name before starting the project.`]),
          ],
          ...(!project.isPrimary ? { secondaryInstance: { primaryId: primaryInstanceOf(project.projectId), envMode: project.envMode, commentOnPullRequest: project.commentOnPullRequest } } : {}),
        });
      } catch (error) {
        // A full run keeps going without this project, so one broken project does not cost every other project its backup.
        if (only || signal.aborted || error instanceof StopRun) throw error;
        const message = error instanceof Error ? error.message : String(error);
        skipped.push({ id: project.id, projectName: project.name, error: message.slice(0, 500) });
        step(id, `Skipped ${project.name}: ${message}`, db);
        logger.warn({ id, projectId: project.id }, "full-backup.project-skipped");
        fs.rmSync(partPath, { force: true });
      }
    }

    if (only) {
      const partPath = path.join(dir, `project-${only.id}.spbackup`);
      if (!projects.length || !fs.existsSync(partPath)) throw new Error("The project was not archived.");
      fs.renameSync(partPath, partial);
      fs.chmodSync(partial, 0o600);
      fs.renameSync(partial, final);
      finished = { size: fs.statSync(final).size, count: 1 };
    } else {
      if (!instance) throw new Error("The instance part was not created.");
      step(id, "Sealing the backup into one file", db);
      const identity = ensureInstanceIdentity(db);
      const manifest: FullManifest = {
        kind: "full", format: FULL_FORMAT, createdAt: now(), stackportVersion: packageVersion(), schemaVersion: LATEST_SCHEMA_VERSION,
        source: { instance: identity }, instance, projects,
        ...(skipped.length ? { skippedProjects: skipped } : {}),
        notCarried: [
          "containers, images and build cache (rebuilt when each project is started)",
          "certificates (issued again for the hostnames when DNS points at the new host)",
          "deploy history, logs and metric samples",
          "TCP exposures (public ports are chosen per instance)",
        ],
      };
      if (scheduled) {
        const partsSize = instance.size + projects.reduce((sum, project) => sum + project.size, 0);
        if (partsSize >= FULL_BACKUP_MAX_UPLOAD_BYTES) throw new Error("The full archive would exceed the dashboard restore limit.");
        await ensureBackupSpace(scheduledBackupsDir(), partsSize);
      }
      await fullBackupInWorker({ kind: "seal", file: partial, passphrase, guard: !!scheduled, dir, instancePath, manifest }, signal);
      signal.throwIfAborted();
      fs.chmodSync(partial, 0o600);
      fs.renameSync(partial, final);
      finished = { size: fs.statSync(final).size, count: projects.length };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Anything still stopped is given back before the failure is reported.
    for (const [projectId, original] of Object.entries(quiesced)) {
      if (recoveryAttempted.has(Number(projectId))) continue; // a failed recovery is retried by the monitor under its own action slot
      const problem = await giveBack(Number(projectId), original, engine, db);
      if (problem) problems.push(problem);
      else { delete quiesced[String(projectId)]; setQuiesced(id, quiesced, db); }
    }
    failure = [...new Set([message, ...problems])].join(" ");
  }
  const cleaned = await cleanupFullBackup(id, finished ? [partial] : [partial, final], scheduled ? engine : null);
  if (finished) {
    const warning = skipped.length ? `${skipped.length} project${skipped.length === 1 ? " was" : "s were"} not backed up: ${skipped.map((entry) => `${entry.projectName} (${entry.error})`).join("; ")}`.slice(0, 1500) : null;
    db.prepare("UPDATE full_backups SET state = 'done', size = ?, warning = ?, updated_at = ?, cleanup_pending = ? WHERE id = ?").run(finished.size, warning, now(), Number(!cleaned), id);
    step(id, only ? "Done: the project's archive is ready."
      : `Done: ${finished.count} project${finished.count === 1 ? "" : "s"} and the instance in one file.${skipped.length ? ` ${skipped.length} skipped.` : ""}${scheduled ? "" : " Download it now; it is kept for 24 hours."}`, db);
    auditLog("system", only ? "project-backup.finished" : "full-backup.finished", id, "ok", { projects: finished.count, skipped: skipped.length });
  } else {
    db.prepare("UPDATE full_backups SET state = 'failed', file = ?, error = ?, quiesced_json = ?, updated_at = ?, cleanup_pending = ? WHERE id = ?")
      .run(cleaned ? null : path.basename(final), failure ?? "Backup failed.", JSON.stringify(quiesced), now(), Number(!cleaned), id);
    auditLog("system", "full-backup.finished", id, "fail", { error: failure });
  }
}

export function getFullBackup(id: string, db: Database.Database = getDatabase()): FullView | null {
  const r = row(id, db);
  return r ? view(r) : null;
}

export function listFullBackups(db: Database.Database = getDatabase()): FullView[] {
  return (db.prepare("SELECT * FROM full_backups WHERE scheduled = 0 ORDER BY created_at DESC LIMIT 10").all() as Row[]).map(view);
}

/** The finished file of a backup, for download; null when it is not (or no longer) there. */
export function fullBackupFile(id: string, db: Database.Database = getDatabase()): { path: string; name: string; size: number } | null {
  const r = row(id, db);
  if (!r || r.state !== "done" || !r.file || r.file !== path.basename(r.file)) return null;
  const file = path.join(r.scheduled ? scheduledBackupsDir() : backupsDir(), r.file);
  try { return { path: file, name: r.file, size: fs.statSync(file).size }; } catch { return null; }
}

export function deleteFullBackup(id: string, db: Database.Database = getDatabase()): boolean {
  const r = row(id, db);
  if (!r || r.scheduled || r.state === "running" || r.quiesced_json !== "{}" || r.cleanup_pending) return false;
  if (r.file && r.file === path.basename(r.file)) fs.rmSync(path.join(backupsDir(), r.file), { force: true });
  db.prepare("DELETE FROM full_backups WHERE id = ?").run(id);
  return true;
}

/** Recovers interrupted jobs and retries cleanup that could not finish on an earlier attempt. */
export async function reconcileFullBackups(db: Database.Database = getDatabase()): Promise<void> {
  for (const r of db.prepare("SELECT * FROM full_backups WHERE state = 'running' OR quiesced_json <> '{}' OR cleanup_pending = 1").all() as Row[]) {
    if (inFlight.has(r.id)) continue;
    inFlight.add(r.id);
    try {
      const problems: string[] = [];
      const quiesced = JSON.parse(r.quiesced_json) as Record<string, Original>;
      const needsCleanup = r.state === "running" || r.cleanup_pending === 1;
      const engine = Object.keys(quiesced).length || (needsCleanup && r.scheduled && fs.existsSync(workDir(r.id)))
        ? await fullDeps.engine().catch(() => null) : null;
      for (const [projectId, original] of Object.entries(quiesced)) {
        const problem = await new Promise<string | null>((resolve) => {
          const slot = actionRegistry.tryStart(projectRepoKey(Number(projectId)), "backup-recovery", { projectId: Number(projectId), triggeredBy: "backup" }, async () => {
            const failure = await giveBack(Number(projectId), original, engine, db).catch((error: unknown) => error instanceof Error ? error.message : String(error));
            resolve(failure);
            return { ok: failure === null, output: failure ?? "recovered" };
          });
          if (!slot) resolve(`Project ${projectId} is busy; recovery will be retried.`);
        });
        if (problem) problems.push(problem);
        else { delete quiesced[String(projectId)]; setQuiesced(r.id, quiesced, db); }
      }
      const cleaned = !needsCleanup || await cleanupFullBackup(r.id, await interruptedFiles(r, db), r.scheduled ? engine : null);
      if (r.state === "running") {
        const error = `Interrupted by a restart.${problems.length ? ` ${problems.join(" ")}` : r.scheduled ? "" : " Every project was given back."}`;
        db.prepare("UPDATE full_backups SET state = 'failed', file = ?, error = ?, updated_at = ?, cleanup_pending = ? WHERE id = ?")
          .run(cleaned ? null : r.file, error, now(), Number(!cleaned), r.id);
        auditLog("system", "full-backup.interrupted", r.id, problems.length || !cleaned ? "fail" : "ok", { problems, cleanupPending: !cleaned });
      } else if (r.cleanup_pending && cleaned) {
        db.prepare("UPDATE full_backups SET file = ?, cleanup_pending = 0 WHERE id = ?").run(r.state === "done" ? r.file : null, r.id);
      }
    } catch (error) {
      logger.warn({ id: r.id, err: error }, "full-backup.recovery-failed");
    } finally {
      inFlight.delete(r.id);
    }
  }
  for (const r of db.prepare("SELECT * FROM full_backups WHERE scheduled = 0 AND state != 'running' AND quiesced_json = '{}' AND cleanup_pending = 0").all() as Row[]) {
    if (Date.parse(r.updated_at) < Date.now() - KEEP_MS) deleteFullBackup(r.id, db);
  }
}
