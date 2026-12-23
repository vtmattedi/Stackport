import { execFile } from "child_process";
import { promisify } from "util";
import { config } from "../../config/env";
import { getDatabase } from "../../config/database";
import { notifySystemUpdateFailed } from "../notifications/operations";
import { enqueueNotificationTx } from "../notifications/operations";
import { systemUpdateFailedEvent } from "../notifications/events";
import { randomUUID } from "crypto";
import { logger } from "../../shared/logger";
import type { UpdateTarget } from "./releaseCatalog";

const exec = promisify(execFile);
const NAME = "stackport-updater";
const LABEL = "io.stackport.self-update";

export interface SelfUpdateStatus {
  id: string;
  status: "running" | "success" | "failed" | "rolled-back";
  output: string;
  startedAt?: string;
  phase?: "preparing" | "backup" | "switching" | "verifying" | "rollback";
  target?: string;
}

export class SelfUpdateBusyError extends Error {}

async function docker(args: string[]) {
  return exec("docker", args, {timeout: 30_000, maxBuffer: 2 * 1024 * 1024});
}

interface UpdaterContainer {
  Id: string;
  Created?: string;
  Config: {Labels?: Record<string, string>};
  State: {Running: boolean; ExitCode: number; Status: string};
}

function active(info: UpdaterContainer): boolean {
  return info.State.Running || ["created", "restarting"].includes(info.State.Status);
}

async function inspectUpdater(): Promise<UpdaterContainer | null> {
  try {
    const {stdout} = await docker(["inspect", NAME]);
    const info = JSON.parse(stdout)[0] as UpdaterContainer;
    // eslint-disable-next-line security/detect-object-injection -- a read of a label by a constant name.
    if (info.Config?.Labels?.[LABEL] !== "true") throw new Error("Updater container name is already in use.");
    return info;
  } catch (error) {
    if (/no such (object|container)/i.test(String((error as {stderr?: string}).stderr))) return null;
    throw error;
  }
}

export async function getSelfUpdateStatus(): Promise<SelfUpdateStatus | null> {
  const info = await inspectUpdater();
  if (!info) return null;
  const logs = await docker(["logs", "--tail", "1000", NAME]);
  const output = [logs.stdout, logs.stderr].filter(Boolean).join("\n").slice(-120_000);
  const status = active(info) ? "running" : info.State.ExitCode !== 0 ? "failed"
    : /^\[stackport\] rollback complete$/m.test(output) ? "rolled-back" : "success";
  const phase = [...output.matchAll(/^\[stackport\] update phase: (preparing|backup|switching|verifying|rollback)$/gm)]
    .at(-1)?.[1] as SelfUpdateStatus["phase"];
  const target = info.Config?.Labels?.["io.stackport.update-target"];
  return {id: info.Id, status, output, startedAt: info.Created, phase, target};
}

/** The image the running Stackport container was started from; the updater runs from it. */
export async function currentImage(): Promise<string> {
  const {stdout} = await docker(["inspect", "--format", "{{.Image}}", config.appServiceName]);
  const image = stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Cannot identify the running Stackport image.");
  return image;
}

/** `docker run` arguments for an updater container. Docker owns that process, so
 *  swapping the app does not kill it. Chroot runs the host's own CLI with its actual
 *  paths, credentials and Docker socket; host networking lets its localhost health
 *  checks work. */
export function updaterRunArgs(image: string, name: string, command: string[], opts: {detach: boolean; /** Extra KEY=value pairs for the host command (never a secret: they show in `docker inspect`). */ env?: string[]; target?: string}): string[] {
  return ["run", opts.detach ? "--detach" : "--rm", "--name", name,
    "--label", `${LABEL}=true`, "--label", "com.docker.compose.project=stackport",
    ...(opts.target ? ["--label", `io.stackport.update-target=${opts.target}`] : []),
    "--network", "host", "--mount", "type=bind,src=/,dst=/host",
    "--entrypoint", "chroot", image, "/host", "/usr/bin/env", "-i",
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "HOME=/root", ...(opts.env ?? []), ...command];
}

let launching = false;

export async function startSelfUpdate(selection?: UpdateTarget): Promise<SelfUpdateStatus> {
  if (launching) throw new SelfUpdateBusyError("A Stackport update is already starting.");
  launching = true;
  const launchId = `launch-${randomUUID()}`;
  try {
    const previous = await inspectUpdater();
    if (previous && active(previous)) throw new SelfUpdateBusyError("A Stackport update is already running.");
    if (previous) await docker(["rm", NAME]);
    const command = ["/usr/local/bin/stackport", "update"];
    if (selection?.tag) command.push(`--version=${selection.tag}`);
    if (selection?.downgrade) command.push("--allow-downgrade");
    if (selection) command.push(`--expected-sha=${selection.sha}`);
    const target = selection?.tag ?? selection?.sha.slice(0, 7);
    const started = await docker(updaterRunArgs(await currentImage(), NAME, command, {detach: true, target}));
    return {id: started.stdout.trim(), status: "running", output: "Stackport update started.", startedAt: new Date().toISOString(), phase: "preparing", target};
  } catch (error) {
    if (!(error instanceof SelfUpdateBusyError)) {
      try { await notifySystemUpdateFailed(launchId); }
      catch { logger.error("notification.update-enqueue-failed"); }
    }
    throw error;
  } finally {
    launching = false;
  }
}

let notificationTimer: NodeJS.Timeout | null = null;
let checkingNotification = false;

/** A detached updater survives replacement of the app. Poll from the new app too,
 *  and persist deduplication so the same failure is not sent after each restart. */
export async function checkSelfUpdateNotification(): Promise<void> {
  if (checkingNotification) return;
  checkingNotification = true;
  try {
    await notifySelfUpdateOutcome(await getSelfUpdateStatus());
  } finally {
    checkingNotification = false;
  }
}

export async function notifySelfUpdateOutcome(status: SelfUpdateStatus | null): Promise<void> {
  if (!status || (status.status !== "failed" && status.status !== "rolled-back")) return;
  const db = getDatabase();
  db.transaction(() => {
    const outcome = `${status.id}:${status.status}`;
    const previous = db.prepare("SELECT value FROM app_meta WHERE key = 'enqueued_self_update_outcome'").get() as { value: string } | undefined;
    if (previous?.value === outcome) return;
    enqueueNotificationTx(db, systemUpdateFailedEvent(status.id, status.status as "failed" | "rolled-back"));
    db.prepare(`INSERT INTO app_meta (key, value, updated_at) VALUES ('enqueued_self_update_outcome', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(outcome);
  }).immediate();
}

export function startSelfUpdateNotifications(): void {
  if (notificationTimer) return;
  const check = (): void => { void checkSelfUpdateNotification().catch(() => logger.error("notification.update-monitor-failed")); };
  check();
  notificationTimer = setInterval(check, 15_000);
  notificationTimer.unref();
}

export function stopSelfUpdateNotifications(): void {
  if (notificationTimer) clearInterval(notificationTimer);
  notificationTimer = null;
}

/** Launches an updater exactly as the Update button does, but has it only prove it
 *  can reach the host CLI and Docker. `stackport update` runs this from a freshly
 *  swapped image before accepting it, so a release can't break its own next update. */
export async function runUpdaterSelfTest(): Promise<string> {
  const probe = "test -x /usr/local/bin/stackport && docker version --format 'docker {{.Server.Version}}'";
  const name = `${NAME}-selftest`;
  // A run killed by its timeout leaves the container behind and would block the next one.
  await docker(["rm", "--force", name]).catch(() => undefined);
  const {stdout} = await exec("docker", updaterRunArgs(await currentImage(), name, ["/bin/sh", "-c", probe], {detach: false}),
    {timeout: 60_000, maxBuffer: 1024 * 1024});
  return stdout.trim();
}
