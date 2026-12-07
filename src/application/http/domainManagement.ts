import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../../modules/identity/middleware/session";
import { requireApiToken } from "../../modules/identity/middleware/apiToken";
import { getManagedDomain, LABEL_RE } from "../../modules/ingress/managedDomains";
import { activeHostinger, getHostingerSettings, hostingerFromCredential, hostingerSettingsSchema, setHostingerSettings } from "../../modules/domainManagement/settings";
import { dnsManager, listDnsZones, setDnsZone } from "../../modules/domainManagement/manager";
import { dnsChangeSchema, DomainManagementError } from "../../modules/domainManagement/provider";
import { auditLog } from "../../shared/logger";
import { hostingerUsageMonitor } from "../../modules/domainManagement/usageMonitor";

const router = Router();
const idSchema = z.coerce.number().int().positive();
const labelSchema = z.string().trim().toLowerCase().regex(LABEL_RE);
const searchSchema = z.object({ domain: labelSchema, tlds: z.array(z.string().trim().toLowerCase().max(100).refine((value) => value.split(".").every((label) => LABEL_RE.test(label)))).min(1).max(10) });

function dnsAccess(scope: "dns_read" | "dns_write") {
  const token = requireApiToken(scope);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.headers.authorization?.startsWith("Bearer spk_")) return requireAuth(req, res, next);
    return token(req, res, () => {
      if (req.apiToken?.projectGroup !== null) { res.status(403).json({ error: "DNS access requires an instance-wide token." }); return; }
      next();
    });
  };
}

function actor(req: Request) { return req.apiToken ? `token:${req.apiToken.name}#${req.apiToken.id}` : `admin:${req.user}`; }

function requireAdminSession(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.authTokenId) { res.status(403).json({ error: "A local admin session is required to approve DNS changes." }); return; }
    next();
  });
}

router.get("/hostinger", requireAuth, (_req, res) => { res.json(getHostingerSettings()); });
router.put("/hostinger", requireAuth, (req, res) => {
  const config = setHostingerSettings(hostingerSettingsSchema.parse(req.body));
  auditLog(actor(req), "hostinger.configure", "hostinger", "ok", { enabled: config.enabled, vpsId: config.vpsId });
  res.json(config);
});
router.post("/hostinger/vps", requireAuth, async (req, res) => {
  const { credentialId } = z.object({ credentialId: z.number().int().positive() }).parse(req.body);
  res.set("Cache-Control", "no-store").json({ servers: await hostingerFromCredential(credentialId).listVps() });
});
router.post("/hostinger/refresh", requireAuth, async (_req, res) => {
  await hostingerUsageMonitor.refresh();
  res.json(getHostingerSettings());
});
router.post("/search", requireAuth, async (req, res) => {
  const { domain, tlds } = searchSchema.parse(req.body);
  res.json({ results: await activeHostinger().client.search(domain, [...new Set(tlds)]) });
});
router.post("/zones/:id/verify", requireAuth, async (req, res) => {
  const domain = getManagedDomain(idSchema.parse(req.params.id));
  if (!domain) throw new DomainManagementError(404, "Managed domain not found.");
  res.json(await activeHostinger().client.verify(domain.name));
});
router.get("/zones", dnsAccess("dns_read"), (_req, res) => { res.json({ zones: listDnsZones() }); });
router.put("/zones/:id", requireAuth, (req, res) => {
  const id = idSchema.parse(req.params.id);
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  setDnsZone(id, enabled);
  auditLog(actor(req), "dns.zone.configure", String(id), "ok", { enabled });
  res.json({ zones: listDnsZones() });
});
router.get("/zones/:id/records", dnsAccess("dns_read"), async (req, res) => {
  res.set("Cache-Control", "no-store").json({ records: await dnsManager.list(idSchema.parse(req.params.id)) });
});
router.post("/zones/:id/records/preview", dnsAccess("dns_write"), async (req, res) => {
  res.json(await dnsManager.preview(idSchema.parse(req.params.id), actor(req), dnsChangeSchema.parse(req.body), !req.apiToken || req.apiToken.scopes.includes("dns_read"), req.apiToken?.id));
});
router.get("/approvals", requireAdminSession, (_req, res) => {
  res.set("Cache-Control", "no-store").json({ approvals: dnsManager.pendingApprovals() });
});
router.post("/zones/:id/records/confirm", requireAdminSession, async (req, res) => {
  res.json(await dnsManager.approve(idSchema.parse(req.params.id), actor(req), z.object({ confirmationId: z.string().uuid() }).parse(req.body).confirmationId));
});
router.post("/zones/:id/records/reject", requireAdminSession, (req, res) => {
  dnsManager.reject(idSchema.parse(req.params.id), actor(req), z.object({ confirmationId: z.string().uuid() }).parse(req.body).confirmationId);
  res.status(204).end();
});
router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof DomainManagementError) { res.status(error.status).json({ error: error.message }); return; }
  if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join(". ") }); return; }
  next(error);
});

export default router;
