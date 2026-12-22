import crypto from "crypto";
import { getDatabase } from "../../config/database";
import { auditLog, logger } from "../../shared/logger";
import { requestAutoDeploy } from "../automation/autoDeploy";
import { getApp, getAppSecrets, getInstallation, listRepositories, setInstallationStatus, upsertInstallation } from "./store";
import { defaultGithubClient, type GithubClient } from "./client";
import { deployRelease, holdForCi, settleRepository } from "./ci";

/**
 * The one webhook endpoint of the GitHub App (see docs/operations/github-app.md).
 *
 * The order matters: the signature is checked against the raw bytes first; the delivery is then written to the
 * database, and only after that does the endpoint answer 2xx, so a delivery GitHub believes was received is not lost
 * to a crash. A delivery id seen before is acknowledged without being handled twice. What is stored is a reduced copy
 * (the fields handled below, never the raw body), so it is bounded and holds nothing we do not use.
 *
 * Revoked or suspended access only disables new calls. Nothing here removes a running container or project data.
 */

export type DeliveryStatus = "received" | "processed" | "ignored" | "failed";

export interface StoredPayload {
  event: string;
  action: string | null;
  installationId: number | null;
  repository: { id: number; fullName: string } | null;
  ref: string | null;
  after: string | null;
  deleted: boolean;
  commit: { message: string | null; author: string | null; at: string | null } | null;
  account: { id: number; login: string; type: string } | null;
  permissions: Record<string, string> | null;
  suspended: boolean;
  /** A release event: its tag, and whether it is a draft or prerelease (module M3). */
  release?: { tag: string; prerelease: boolean; draft: boolean } | null;
  /** A check suite or workflow run event: the commit and how it ended (module M2). */
  check?: { sha: string; status: string | null; conclusion: string | null } | null;
  added: { id: number; fullName: string; isPrivate: boolean }[];
  removed: { id: number; fullName: string }[];
}

export interface IntakeResult { status: number; body: Record<string, unknown> }

const MAX_FIELD = 300;
const ZERO_SHA = /^0+$/;
const clip = (value: unknown): string | null => (typeof value === "string" ? value.slice(0, MAX_FIELD) : null);

/** Constant-time check of `X-Hub-Signature-256` against the raw body. */
export function verifyAppSignature(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(header);
  // Compared as bytes: a header of the right character count can still be longer in bytes, and timingSafeEqual throws on that.
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const int = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) ? value : null);

/** The fields the handlers use, and nothing else. */
export function reducePayload(event: string, raw: unknown): StoredPayload {
  const body = obj(raw) ?? {};
  const installation = obj(body["installation"]);
  const repository = obj(body["repository"]);
  const account = obj(installation?.["account"]);
  const head = obj(body["head_commit"]);
  const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj).filter((v): v is Json => v !== null) : []);
  const repoId = int(repository?.["id"]);
  const permissions = obj(installation?.["permissions"]);
  const release = obj(body["release"]);
  const suite = obj(body["check_suite"]) ?? obj(body["workflow_run"]);
  return {
    event,
    action: clip(body["action"]),
    installationId: int(installation?.["id"]),
    repository: repoId !== null && typeof repository?.["full_name"] === "string" ? { id: repoId, fullName: clip(repository["full_name"]) ?? "" } : null,
    ref: clip(body["ref"]),
    after: clip(body["after"]),
    deleted: body["deleted"] === true,
    commit: head ? { message: clip(head["message"])?.split("\n")[0] ?? null, author: clip(obj(head["author"])?.["name"]), at: clip(head["timestamp"]) } : null,
    account: account && int(account["id"]) !== null && typeof account["login"] === "string" ? { id: account["id"] as number, login: clip(account["login"]) ?? "", type: clip(account["type"]) ?? "User" } : null,
    permissions: permissions ? Object.fromEntries(Object.entries(permissions).filter(([, v]) => typeof v === "string").slice(0, 50).map(([k, v]) => [k.slice(0, 60), String(v).slice(0, 20)])) : null,
    suspended: typeof installation?.["suspended_at"] === "string",
    release: release && typeof release["tag_name"] === "string" ? { tag: clip(release["tag_name"]) ?? "", prerelease: release["prerelease"] === true, draft: release["draft"] === true } : null,
    check: suite && typeof suite["head_sha"] === "string" ? { sha: clip(suite["head_sha"]) ?? "", status: clip(suite["status"]), conclusion: clip(suite["conclusion"]) } : null,
    added: list(body["repositories_added"]).filter((r) => int(r["id"]) !== null && typeof r["full_name"] === "string").slice(0, 500).map((r) => ({ id: r["id"] as number, fullName: clip(r["full_name"]) ?? "", isPrivate: r["private"] === true })),
    removed: list(body["repositories_removed"]).filter((r) => int(r["id"]) !== null && typeof r["full_name"] === "string").slice(0, 500).map((r) => ({ id: r["id"] as number, fullName: clip(r["full_name"]) ?? "" })),
  };
}

// ---- intake

/** Verifies, stores, and returns what to answer. Processing happens after the answer (see `processDelivery`). */
export function receiveAppDelivery(rawBody: Buffer, headers: { signature?: string; deliveryId?: string; event?: string }): { result: IntakeResult; deliveryId: string | null } {
  const secrets = getAppSecrets();
  if (!secrets || !getApp()) return { result: { status: 404, body: { error: "No GitHub App is registered" } }, deliveryId: null };
  if (!verifyAppSignature(secrets.webhookSecret, rawBody, headers.signature)) {
    auditLog("github", "github-app.webhook", "-", "fail", { reason: "invalid_signature" });
    return { result: { status: 401, body: { error: "Invalid signature" } }, deliveryId: null };
  }
  const deliveryId = headers.deliveryId ?? "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(deliveryId)) return { result: { status: 400, body: { error: "Missing or malformed X-GitHub-Delivery" } }, deliveryId: null };
  const event = (headers.event ?? "unknown").slice(0, 60);
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody.toString("utf8")); }
  catch { return { result: { status: 400, body: { error: "Expected a JSON body" } }, deliveryId: null }; }

  const stored = reducePayload(event, parsed);
  const db = getDatabase();
  // One statement: the row is there, durably, or it is not, before GitHub is told it was received.
  const inserted = db.prepare(
    "INSERT INTO github_app_deliveries (delivery_id, event, action, installation_id, payload_json, status) VALUES (?, ?, ?, ?, ?, 'received') ON CONFLICT(delivery_id) DO NOTHING",
  ).run(deliveryId, event, stored.action, stored.installationId, JSON.stringify(stored));
  if (inserted.changes === 0) return { result: { status: 200, body: { ok: true, duplicate: true } }, deliveryId: null };
  return { result: { status: 202, body: { ok: true } }, deliveryId };
}

// ---- handling

interface DeliveryRow { delivery_id: string; payload_json: string; status: string; attempts: number }

function finish(deliveryId: string, status: DeliveryStatus, detail: string | null): void {
  getDatabase().prepare("UPDATE github_app_deliveries SET status = ?, last_error = ?, processed_at = CURRENT_TIMESTAMP WHERE delivery_id = ?").run(status, detail, deliveryId);
}

interface ProjectTarget {
  id: number; name: string; paused: number; deploy_trigger: string; desired_branch: string | null; last_commit_sha: string | null; github_deploy_on: string | null;
}

/** Projects bound to this repository id through this installation. */
function projectsFor(installationId: number, repositoryId: number): ProjectTarget[] {
  return getDatabase().prepare(
    `SELECT i.id, CASE WHEN p.primary_instance_id = i.id THEN p.name ELSE p.name || ' · ' || i.name END AS name, i.paused, i.deploy_trigger, i.desired_branch, i.last_commit_sha, i.github_deploy_on
     FROM project_instances i JOIN projects p ON p.id = i.project_id
     WHERE p.github_auth_mode = 'app' AND p.github_installation_id = ? AND p.github_repository_id = ?`,
  ).all(installationId, repositoryId) as ProjectTarget[];
}

/** What a push does, as `[status, detail]`. */
function handlePush(payload: StoredPayload): [DeliveryStatus, string] {
  if (payload.installationId === null || !payload.repository) return ["ignored", "A push without an installation or repository"];
  const installation = getInstallation(payload.installationId);
  if (!installation || installation.status !== "linked") return ["ignored", "The installation is not linked to Stackport, so its pushes are ignored"];
  if (!listRepositories(payload.installationId).some((r) => r.repositoryId === payload.repository?.id)) return ["ignored", "The App does not have access to this repository"];
  if (payload.deleted || !payload.after || ZERO_SHA.test(payload.after)) return ["ignored", "The branch was deleted"];
  const targets = projectsFor(payload.installationId, payload.repository.id);
  if (targets.length === 0) return ["ignored", `No project deploys ${payload.repository.fullName} through the App`];

  const outcomes: string[] = [];
  for (const project of targets) {
    if (project.github_deploy_on === "release") { outcomes.push(`${project.name}: deploys on a release, not on a push`); continue; }
    if (project.paused) { outcomes.push(`${project.name}: paused`); continue; }
    if (project.deploy_trigger === "manual") { outcomes.push(`${project.name}: deploys are manual`); continue; }
    if (!project.desired_branch) { outcomes.push(`${project.name}: no auto-deploy branch`); continue; }
    if (payload.ref !== `refs/heads/${project.desired_branch}`) { outcomes.push(`${project.name}: push to ${payload.ref ?? "an unknown ref"}, not ${project.desired_branch}`); continue; }
    if (payload.after === project.last_commit_sha) { outcomes.push(`${project.name}: commit already deployed`); continue; }
    if (project.github_deploy_on === "ci") {
      // Held until its checks pass; a newer push replaces it. It is settled right after this (and again when a check finishes).
      holdForCi(project.id, payload.after);
      outcomes.push(`${project.name}: waiting for checks`);
      continue;
    }
    const outcome = requestAutoDeploy(project.id, { sha: payload.after, commitMessage: payload.commit?.message ?? null, commitAuthor: payload.commit?.author ?? null, commitAt: payload.commit?.at ?? null }, "webhook");
    outcomes.push(`${project.name}: ${outcome === "started" ? "deploy started" : "deploy queued"}`);
    auditLog("github", "github-app.deploy", project.name, "ok", { sha: payload.after.slice(0, 7), outcome });
  }
  const deployed = outcomes.some((o) => /deploy (started|queued)|waiting for checks/.test(o));
  return [deployed ? "processed" : "ignored", outcomes.join("; ")];
}

function handleInstallation(payload: StoredPayload): [DeliveryStatus, string] {
  if (payload.installationId === null) return ["ignored", "An installation event without an installation"];
  const id = payload.installationId;
  switch (payload.action) {
    case "created":
      if (!payload.account) return ["ignored", "No account in the event"];
      // Seen here first, so unlinked: only the owner proving it (Settings > GitHub) makes it usable.
      upsertInstallation({ installationId: id, accountId: payload.account.id, accountLogin: payload.account.login, accountType: payload.account.type, permissions: payload.permissions ?? {}, suspended: false }, false);
      return ["processed", `Installation on ${payload.account.login} recorded; it stays unlinked until it is connected`];
    case "deleted":
      if (!getInstallation(id)) return ["ignored", "An installation we did not know"];
      setInstallationStatus(id, "removed");
      return ["processed", "Installation removed. Projects keep running; deploys through it stop"];
    case "suspend":
      if (!getInstallation(id)) return ["ignored", "An installation we did not know"];
      setInstallationStatus(id, "suspended");
      return ["processed", "Installation suspended. Projects keep running; deploys through it stop"];
    case "unsuspend": {
      const known = getInstallation(id);
      if (!known) return ["ignored", "An installation we did not know"];
      // Back to what it was: only an installation that was proved stays proved.
      setInstallationStatus(id, known.linkedAt ? "linked" : "unlinked");
      return ["processed", "Installation unsuspended"];
    }
    case "new_permissions_accepted":
      if (!getInstallation(id) || !payload.account) return ["ignored", "An installation we did not know"];
      upsertInstallation({ installationId: id, accountId: payload.account.id, accountLogin: payload.account.login, accountType: payload.account.type, permissions: payload.permissions ?? {}, suspended: payload.suspended }, false);
      return ["processed", "New permissions recorded"];
    default:
      return ["ignored", `Installation action "${payload.action ?? "unknown"}" is not used`];
  }
}

function handleRepositories(payload: StoredPayload): [DeliveryStatus, string] {
  if (payload.installationId === null) return ["ignored", "An event without an installation"];
  const installation = getInstallation(payload.installationId);
  if (!installation || installation.status === "removed") return ["ignored", "An installation we do not track"];
  const db = getDatabase();
  db.transaction(() => {
    for (const repo of payload.removed) db.prepare("UPDATE github_app_repositories SET access_status = 'revoked', updated_at = CURRENT_TIMESTAMP WHERE repository_id = ? AND installation_id = ?").run(repo.id, payload.installationId);
    // Only a linked installation's repositories become usable; an unlinked one is recorded when it is linked and refreshed.
    if (installation.status !== "linked") return;
    for (const repo of payload.added) {
      db.prepare(
        `INSERT INTO github_app_repositories (repository_id, installation_id, full_name, is_private, access_status, updated_at) VALUES (?, ?, ?, ?, 'granted', CURRENT_TIMESTAMP)
         ON CONFLICT(repository_id) DO UPDATE SET installation_id = excluded.installation_id, full_name = excluded.full_name, is_private = excluded.is_private, access_status = 'granted', updated_at = CURRENT_TIMESTAMP`,
      ).run(repo.id, payload.installationId, repo.fullName, repo.isPrivate ? 1 : 0);
    }
  })();
  return ["processed", `${payload.added.length} added, ${payload.removed.length} removed. Running projects are not touched`];
}

export function handlePayload(payload: StoredPayload): [DeliveryStatus, string] {
  switch (payload.event) {
    case "ping": return ["processed", "Webhook verified"];
    case "push": return handlePush(payload);
    case "installation": return handleInstallation(payload);
    case "installation_repositories": return handleRepositories(payload);
    default: return ["ignored", `The "${payload.event}" event is not used`];
  }
}

/** Events that need a call to GitHub to be handled, so they go through `processDeliveryAsync`. */
const ASYNC_EVENTS = new Set(["release", "check_suite", "workflow_run"]);

async function handleAsync(payload: StoredPayload, client: GithubClient): Promise<[DeliveryStatus, string]> {
  if (payload.installationId === null || !payload.repository) return ["ignored", "An event without an installation or repository"];
  const installation = getInstallation(payload.installationId);
  if (!installation || installation.status !== "linked") return ["ignored", "The installation is not linked to Stackport, so its events are ignored"];
  if (!listRepositories(payload.installationId).some((r) => r.repositoryId === payload.repository?.id)) return ["ignored", "The App does not have access to this repository"];

  if (payload.event === "release") {
    if ((payload.action !== "published" && payload.action !== "released") || !payload.release) return ["ignored", `Release action "${payload.action ?? "unknown"}" is not used`];
    const detail = await deployRelease(payload.installationId, payload.repository.id, payload.release.tag, payload.release.prerelease, payload.release.draft, client);
    return [/deploy (started|queued)/.test(detail) ? "processed" : "ignored", detail];
  }
  // check_suite and workflow_run: only a finished one can change what a held commit does.
  if (payload.action !== "completed" || !payload.check) return ["ignored", `The "${payload.event}" event is only used when it completes`];
  const results = await settleRepository(payload.installationId, payload.repository.id, payload.check.sha, new Date(), client);
  if (results.length === 0) return ["ignored", `No project is waiting for the checks of ${payload.check.sha.slice(0, 7)}`];
  return ["processed", results.join(", ")];
}

/** Handles any stored delivery, including the ones that need GitHub: releases and finished checks. After a push, projects
 *  that wait for checks are settled at once (the checks may already be done). */
export async function processDeliveryAsync(deliveryId: string, client: GithubClient = defaultGithubClient()): Promise<DeliveryStatus | null> {
  const db = getDatabase();
  const row = db.prepare("SELECT delivery_id, payload_json, status, attempts FROM github_app_deliveries WHERE delivery_id = ?").get(deliveryId) as DeliveryRow | undefined;
  if (!row) return null;
  let payload: StoredPayload;
  try { payload = JSON.parse(row.payload_json) as StoredPayload; }
  catch { return processDelivery(deliveryId); }
  if (!ASYNC_EVENTS.has(payload.event)) {
    const status = processDelivery(deliveryId);
    if (payload.event === "push" && status === "processed" && payload.installationId !== null && payload.repository && payload.after) {
      await settleRepository(payload.installationId, payload.repository.id, payload.after, new Date(), client).catch((err: unknown) => logger.warn({ err, deliveryId }, "github-app: settling held commits after a push failed"));
    }
    return status;
  }
  db.prepare("UPDATE github_app_deliveries SET attempts = attempts + 1 WHERE delivery_id = ?").run(deliveryId);
  try {
    const [status, detail] = await handleAsync(payload, client);
    finish(deliveryId, status, detail);
    return status;
  } catch (err) {
    finish(deliveryId, "failed", err instanceof Error ? err.message.slice(0, 500) : "failed");
    logger.warn({ err, deliveryId }, "github-app: a delivery could not be handled");
    return "failed";
  }
}

/** At start-up: every delivery stored but not handled, or failed with attempts left, including the ones that need GitHub. */
export async function resumeAllDeliveries(client: GithubClient = defaultGithubClient()): Promise<number> {
  const rows = getDatabase().prepare("SELECT delivery_id FROM github_app_deliveries WHERE status = 'received' OR (status = 'failed' AND attempts < ?) ORDER BY received_at").all(3) as { delivery_id: string }[];
  for (const row of rows) await processDeliveryAsync(row.delivery_id, client);
  return rows.length;
}

const MAX_ATTEMPTS = 3;

/** Handles a stored delivery. A failure is recorded and retried (at start-up, or by hand) up to three times. */
export function processDelivery(deliveryId: string): DeliveryStatus | null {
  const db = getDatabase();
  const row = db.prepare("SELECT delivery_id, payload_json, status, attempts FROM github_app_deliveries WHERE delivery_id = ?").get(deliveryId) as DeliveryRow | undefined;
  if (!row) return null;
  // Events that need GitHub are left for processDeliveryAsync, which the endpoint and start-up use.
  try { if (ASYNC_EVENTS.has((JSON.parse(row.payload_json) as StoredPayload).event)) return "received"; } catch { /* handled below */ }
  db.prepare("UPDATE github_app_deliveries SET attempts = attempts + 1 WHERE delivery_id = ?").run(deliveryId);
  try {
    const [status, detail] = handlePayload(JSON.parse(row.payload_json) as StoredPayload);
    finish(deliveryId, status, detail);
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : "failed";
    finish(deliveryId, "failed", message);
    logger.warn({ err, deliveryId }, "github-app: a delivery could not be handled");
    return "failed";
  }
}

/** A crash between intake and handling leaves rows `received`; a failure leaves `failed`. Both are tried again. */
export function resumeDeliveries(): number {
  const rows = getDatabase().prepare("SELECT delivery_id FROM github_app_deliveries WHERE status = 'received' OR (status = 'failed' AND attempts < ?) ORDER BY received_at").all(MAX_ATTEMPTS) as { delivery_id: string }[];
  for (const row of rows) processDelivery(row.delivery_id);
  return rows.length;
}

/** Replays a stored delivery by hand. It is handled again from the stored copy; the signature was checked at intake. */
export function replayDelivery(deliveryId: string): Promise<DeliveryStatus | null> {
  return processDeliveryAsync(deliveryId);
}

export interface DeliveryView {
  deliveryId: string; event: string; action: string | null; installationId: number | null;
  repository: string | null; ref: string | null;
  status: DeliveryStatus; attempts: number; receivedAt: string; processedAt: string | null; detail: string | null;
}

export function listDeliveries(limit = 50, binding?: { installationId: number; repositoryId: number }): DeliveryView[] {
  const rows = getDatabase().prepare(`
    SELECT delivery_id, event, action, installation_id, status, attempts, received_at, processed_at, last_error,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.repository.fullName') END AS repository,
      CASE WHEN json_valid(payload_json) THEN COALESCE(
        json_extract(payload_json, '$.ref'), json_extract(payload_json, '$.release.tag'), json_extract(payload_json, '$.check.sha')
      ) END AS ref
    FROM github_app_deliveries
    WHERE ? IS NULL OR (installation_id = ? AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.repository.id') END = ?)
    ORDER BY received_at DESC, rowid DESC LIMIT ?
  `).all(binding?.installationId ?? null, binding?.installationId ?? null, binding?.repositoryId ?? null, Math.min(Math.max(Math.trunc(limit), 1), 200)) as {
    delivery_id: string; event: string; action: string | null; installation_id: number | null;
    status: string; attempts: number; received_at: string; processed_at: string | null; last_error: string | null;
    repository: unknown; ref: unknown;
  }[];
  return rows.map((row) => ({
    deliveryId: row.delivery_id, event: row.event, action: row.action, installationId: row.installation_id,
    repository: clip(row.repository), ref: clip(row.ref),
    status: (["received", "processed", "ignored", "failed"] as const).find((status) => status === row.status) ?? "received",
    attempts: row.attempts, receivedAt: row.received_at, processedAt: row.processed_at, detail: row.last_error,
  }));
}

/** 14 days for handled deliveries, 30 for failed ones. */
export function pruneDeliveries(nowMs: number = Date.now()): number {
  const day = 24 * 60 * 60 * 1000;
  const db = getDatabase();
  const handled = db.prepare("DELETE FROM github_app_deliveries WHERE status IN ('processed', 'ignored') AND received_at < ?").run(new Date(nowMs - 14 * day).toISOString().replace("T", " ").slice(0, 19));
  const failed = db.prepare("DELETE FROM github_app_deliveries WHERE status = 'failed' AND received_at < ?").run(new Date(nowMs - 30 * day).toISOString().replace("T", " ").slice(0, 19));
  return handled.changes + failed.changes;
}
