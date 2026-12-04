import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/session";
import { auditLog } from "../../../shared/logger";
import { ApiTokenError, createApiToken, listApiTokens, revokeApiToken } from "../apiTokens";
import { listMcpTools } from "../../../transports/mcp/catalog";

/** Admin management of API tokens (session auth). The token value is returned only by
 *  POST, once; nothing else ever returns it. */
const router = Router();

router.get("/", requireAuth, (_req: Request, res: Response): void => {
  res.json(listApiTokens());
});

/** What the MCP endpoint offers, read back from a real server: every tool, the token scope it needs, and its parameters. */
router.get("/tools", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  res.json({ tools: await listMcpTools() });
});

router.post("/", requireAuth, (req: Request, res: Response): void => {
  try {
    const { token, record } = createApiToken({ name: req.body?.name, expiresInDays: req.body?.expiresInDays, scope: req.body?.scope, projectGroup: req.body?.projectGroup, logs: req.body?.logs, actionLogs: req.body?.actionLogs, dnsReadConfirmed: req.body?.dnsReadConfirmed, dnsWriteConfirmed: req.body?.dnsWriteConfirmed });
    auditLog(req.user ?? "unknown", "api-token.create", record.name, "ok", { tokenId: record.id, expiresAt: record.expiresAt, scopes: record.scopes, projectGroup: record.projectGroup });
    res.status(201).json({ token, record });
  } catch (err) {
    if (err instanceof ApiTokenError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
});

router.delete("/:id", requireAuth, (req: Request<{ id: string }>, res: Response): void => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) { res.status(400).json({ error: "Invalid id" }); return; }
  if (!revokeApiToken(id)) { res.status(404).json({ error: "Token not found or already revoked" }); return; }
  auditLog(req.user ?? "unknown", "api-token.revoke", String(id), "ok");
  res.status(204).end();
});

export default router;
