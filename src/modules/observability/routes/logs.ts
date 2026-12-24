import { Router, Request, Response } from "express";
import { requireAuth } from "../../identity/middleware/session";
import { queryAuditEntries } from "../../../shared/auditStore";
import { ACTIVITY_KINDS, listActivity, parseActivityCursor, type ActivityKind } from "../activity";

const router = Router();

function getQueryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

router.get("/", requireAuth, (req: Request, res: Response): void => {
  res.json(queryAuditEntries({
    q: getQueryString(req.query["q"]),
    actor: getQueryString(req.query["actor"]),
    action: getQueryString(req.query["action"]),
    target: getQueryString(req.query["target"]),
    from: getQueryString(req.query["from"]),
    to: getQueryString(req.query["to"]),
    page: getPositiveInteger(req.query["page"]),
    pageSize: getPositiveInteger(req.query["pageSize"]),
  }));
});

/** Deploys, changes and sign-ins on one timeline, newest first. */
router.get("/activity", requireAuth, (req: Request, res: Response): void => {
  const kind = getQueryString(req.query["kind"]);
  if (kind && !ACTIVITY_KINDS.includes(kind as ActivityKind)) { res.status(400).json({ error: "Unknown kind" }); return; }
  const before = getQueryString(req.query["before"]);
  if (before && !parseActivityCursor(before)) { res.status(400).json({ error: "Invalid time" }); return; }
  res.json(listActivity({
    kind: kind as ActivityKind | undefined,
    q: getQueryString(req.query["q"]),
    before,
    limit: getPositiveInteger(req.query["limit"]),
    includeReads: req.query["reads"] === "true",
  }));
});

export default router;
