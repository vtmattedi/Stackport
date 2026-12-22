import express, { Router, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { auditLog } from "../../../shared/logger";
import { findProjectByHookId, hasDelivery, recordDelivery, verifySignature } from "../githubWebhooks";
import { requestAutoDeploy } from "../autoDeploy";
import { listProjectInstances } from "../../projects/instances";
import { processDeliveryAsync, receiveAppDelivery } from "../../github/webhook";

const router = Router();

// GitHub sends from a shared pool of IPs, so the app-wide per-IP limiter could drop
// real deliveries. This route gets its own, looser bucket instead.
const hookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many webhook deliveries" },
});

interface PushPayload {
  ref?: string;
  after?: string;
  deleted?: boolean;
  repository?: { full_name?: string };
  head_commit?: { message?: string; timestamp?: string; author?: { name?: string } } | null;
}

const ZERO_SHA = /^0+$/;

// POST /api/hooks/github/app — the GitHub App's one webhook. Authenticated by the App's HMAC secret and registered
// before the per-project route below, whose `:publicId` would otherwise take "app" for a project. The delivery is
// stored before GitHub is answered; it is handled after, and again at start-up if Stackport stopped in between.
router.post(
  "/github/app",
  hookLimiter,
  express.raw({ type: "*/*", limit: "5mb" }),
  (req: Request, res: Response): void => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const { result, deliveryId } = receiveAppDelivery(rawBody, {
      signature: req.header("x-hub-signature-256") ?? undefined,
      deliveryId: req.header("x-github-delivery") ?? undefined,
      event: req.header("x-github-event") ?? undefined,
    });
    res.status(result.status).json(result.body);
    if (deliveryId) setImmediate(() => { void processDeliveryAsync(deliveryId); });
  },
);

// POST /api/hooks/github/:publicId — no login; authenticated by the per-project HMAC secret.
// Mounted before the global JSON parser: push payloads are far larger than its 10 KB
// limit, and the signature has to be checked against the exact raw bytes.
router.post(
  "/github/:publicId",
  hookLimiter,
  express.raw({ type: "*/*", limit: "5mb" }),
  (req: Request<{ publicId: string }>, res: Response): void => {
    const row = findProjectByHookId(req.params.publicId);
    if (!row) { res.status(404).json({ error: "Unknown webhook" }); return; }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const signature = req.header("x-hub-signature-256") ?? undefined;
    if (!verifySignature(row, rawBody, signature)) {
      auditLog("github", "webhook.deploy", row.name, "fail", { reason: "invalid_signature" });
      res.status(401).json({ error: "Invalid signature" });
      return;
    }

    const deliveryId = req.header("x-github-delivery") ?? "";
    const event = req.header("x-github-event") ?? "unknown";
    if (!deliveryId) { res.status(400).json({ error: "Missing X-GitHub-Delivery" }); return; }
    if (hasDelivery(deliveryId)) { res.status(200).json({ ok: true, duplicate: true }); return; }

    const record = (outcome: string, detail: string | null, ref: string | null = null, sha: string | null = null) =>
      recordDelivery(row, { deliveryId, event, ref, sha, outcome, detail });

    if (event === "ping") {
      record("ping", "Hook verified");
      res.status(200).json({ ok: true });
      return;
    }
    if (event !== "push") {
      record("ignored", `Event "${event}" isn't used for deploys`);
      res.status(202).json({ ok: true, ignored: true });
      return;
    }

    let payload: PushPayload;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as PushPayload;
    } catch {
      record("rejected", "Body isn't JSON. Set the hook's content type to application/json.");
      res.status(400).json({ error: "Expected a JSON body" });
      return;
    }

    const ref = payload.ref ?? null;
    const sha = payload.after ?? null;
    const ignore = (detail: string) => {
      record("ignored", detail, ref, sha);
      res.status(202).json({ ok: true, ignored: true, reason: detail });
    };

    if ((payload.repository?.full_name ?? "").toLowerCase() !== (row.github_repo ?? "").toLowerCase()) {
      return ignore(`Push came from ${payload.repository?.full_name ?? "an unknown repo"}, not ${row.github_repo ?? "the project's repo"}`);
    }
    if (payload.deleted || !sha || ZERO_SHA.test(sha)) return ignore("Branch was deleted");

    // One push can concern several instances: each decides for itself by its own branch, trigger, pause state and last deployed commit.
    const instances = listProjectInstances(row.id);
    const listening = instances.filter((instance) => instance.deployTrigger === "webhook");
    if (!listening.length) return ignore("No instance of this project uses the webhook as its deploy trigger right now");
    const onBranch = listening.filter((instance) => instance.desiredBranch && ref === `refs/heads/${instance.desiredBranch}`);
    if (!onBranch.length) return ignore(`Push to ${ref ?? "unknown ref"}, not a branch an instance deploys`);
    const running = onBranch.filter((instance) => !instance.paused);
    if (!running.length) return ignore("The instances on this branch are paused");
    const fresh = running.filter((instance) => instance.lastCommitSha !== sha);
    if (!fresh.length) return ignore("Commit already deployed");

    const commit = {
      sha,
      commitMessage: payload.head_commit?.message?.split("\n")[0] ?? null,
      commitAuthor: payload.head_commit?.author?.name ?? null,
      commitAt: payload.head_commit?.timestamp ?? null,
    };
    const outcomes = fresh.map((instance) => ({ instance, outcome: requestAutoDeploy(instance.id, commit, "webhook") }));
    const started = outcomes.filter(({ outcome }) => outcome === "started").length;
    const names = outcomes.map(({ instance, outcome }) => `${instance.instanceName}: ${outcome}`).join(", ");
    record(started ? "deploying" : "queued", `${started ? "Deploy started" : "Another action is running; deploy queued"} (${names})`, ref, sha);
    auditLog("github", "webhook.deploy", row.name, "ok", { sha: sha.slice(0, 7), instances: outcomes.length, started });
    res.status(202).json({ ok: true, outcome: started ? "started" : "queued", instances: outcomes.map(({ instance, outcome }) => ({ instanceId: instance.id, outcome })) });
  },
);

export default router;
