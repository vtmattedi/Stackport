import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { auditLog } from "../../../shared/logger";
import { getActiveAdminUsername } from "../installation";
import { sendLoginSession } from "../loginSession";
import { requireAuth } from "../middleware/session";
import { getPasskeyScope, type PasskeyScope } from "../passkeyScope";
import {
  authenticatePasskey, authenticationOptions, hasPasskeys, isPasskeyAdminLive, listPasskeys,
  registerPasskey, registrationOptions, renamePasskey, revokePasskey, type PasskeyAdmin,
} from "../passkeys";
import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from "../sessionCookie";
import { getActivePasswordHash } from "./admin";

const router = Router();
// Passkey failures have their own budget so operators can still use password sign-in.
const passkeyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Too many passkey attempts, please try again later" },
});

router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

function scopeForTransport(req: Request): PasskeyScope | null {
  const scope = getPasskeyScope();
  return scope && (scope.origin.startsWith("https:") === req.secure) ? scope : null;
}

function ceremonyScope(req: Request, res: Response): PasskeyScope | null {
  const scope = scopeForTransport(req);
  if (scope && req.get("Origin") === scope.origin && req.get(CLIENT_HEADER) === CLIENT_HEADER_VALUE) return scope;
  res.status(403).json({ error: "Open Stackport at its configured passkey origin to use a passkey." });
  return null;
}

function ceremonyResponse<T extends { id: string }>(req: Request, res: Response): { challenge: string; response: T } | null {
  const { challenge, response } = (req.body ?? {}) as { challenge?: unknown; response?: T };
  if (typeof challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(challenge) && typeof response?.id === "string") {
    return { challenge, response };
  }
  res.status(400).json({ error: "A passkey response and challenge are required." });
  return null;
}

function activeAdmin(req: Request, res: Response): PasskeyAdmin | null {
  if (req.user && req.authTokenId && req.user === getActiveAdminUsername()) return { username: req.user, sessionId: req.authTokenId };
  res.status(403).json({ error: "A local administrator session is required." });
  return null;
}

async function reauthenticate(req: Request, res: Response, admin: PasskeyAdmin): Promise<boolean> {
  const { currentPassword } = (req.body ?? {}) as { currentPassword?: unknown };
  if (typeof currentPassword !== "string" || !currentPassword) {
    res.status(400).json({ error: "Current password is required." });
    return false;
  }
  const hash = getActivePasswordHash();
  const valid = await bcrypt.compare(currentPassword, hash);
  if (!isPasskeyAdminLive(admin) || hash !== getActivePasswordHash()) {
    res.status(401).json({ error: "Administrator session has expired." });
    return false;
  }
  if (valid) return true;
  auditLog(admin.username, "passkey.reauthenticate", "admin", "fail", { ip: req.ip });
  res.status(403).json({ error: "Current password is incorrect." });
  return false;
}

function readName(req: Request, res: Response): string | null {
  const { name } = (req.body ?? {}) as { name?: unknown };
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed.length > 0 && trimmed.length <= 80) return trimmed;
  res.status(400).json({ error: "Passkey name must be between 1 and 80 characters." });
  return null;
}

function readId(req: Request, res: Response): number | null {
  const id = Number(req.params["id"]);
  if (Number.isSafeInteger(id) && id > 0) return id;
  res.status(400).json({ error: "Invalid passkey ID." });
  return null;
}

router.get("/status", (req, res) => {
  const scope = scopeForTransport(req);
  const username = getActiveAdminUsername();
  res.json({ origin: scope && username && hasPasskeys(username, scope) ? scope.origin : null });
});

router.post("/login/options", passkeyLimiter, async (req, res) => {
  const scope = ceremonyScope(req, res);
  if (!scope) return;
  const username = getActiveAdminUsername();
  const options = username && await authenticationOptions(scope, username);
  if (!options) {
    res.status(404).json({ error: "No passkeys are available for this Stackport address." });
    return;
  }
  res.json(options);
});

router.post("/login/verify", passkeyLimiter, async (req, res) => {
  const scope = ceremonyScope(req, res);
  if (!scope) return;
  const attempt = ceremonyResponse<AuthenticationResponseJSON>(req, res);
  if (!attempt) return;
  const username = getActiveAdminUsername();
  const token = username && await authenticatePasskey(scope, username, attempt.challenge, attempt.response);
  if (!username || !token) {
    auditLog(username ?? "unknown", "login", "admin", "fail", { ip: req.ip, method: "passkey" });
    res.status(401).json({ error: "Passkey sign-in failed. Try again or use your password." });
    return;
  }
  sendLoginSession(req, res, username, token, "passkey");
});

router.use(requireAuth);

router.get("/", (req, res) => {
  const admin = activeAdmin(req, res);
  if (!admin) return;
  res.json({ scope: scopeForTransport(req), passkeys: listPasskeys(admin.username) });
});

router.post("/register/options", passkeyLimiter, async (req, res) => {
  const scope = ceremonyScope(req, res);
  if (!scope) return;
  const admin = activeAdmin(req, res);
  if (!admin) return;
  const name = readName(req, res);
  if (!name || !await reauthenticate(req, res, admin)) return;
  const options = await registrationOptions(scope, admin, name);
  if (!options) {
    res.status(409).json({ error: "Passkey setup changed. Start registration again." });
    return;
  }
  res.json(options);
});

router.post("/register/verify", passkeyLimiter, async (req, res) => {
  const scope = ceremonyScope(req, res);
  if (!scope) return;
  const admin = activeAdmin(req, res);
  if (!admin) return;
  const attempt = ceremonyResponse<RegistrationResponseJSON>(req, res);
  if (!attempt) return;
  const verified = await registerPasskey(scope, admin, attempt.challenge, attempt.response);
  auditLog(admin.username, "passkey.register", "admin", verified ? "ok" : "fail", { ip: req.ip });
  if (!verified) {
    res.status(400).json({ error: "Passkey registration failed. Start registration again." });
    return;
  }
  res.status(204).end();
});

router.patch("/:id", passkeyLimiter, async (req, res) => {
  const admin = activeAdmin(req, res);
  if (!admin) return;
  const id = readId(req, res);
  if (id === null) return;
  const name = readName(req, res);
  if (!name || !await reauthenticate(req, res, admin)) return;
  if (!renamePasskey(admin.username, id, name)) {
    res.status(404).json({ error: "Passkey not found." });
    return;
  }
  auditLog(admin.username, "passkey.rename", "admin", "ok", { id });
  res.status(204).end();
});

router.delete("/:id", passkeyLimiter, async (req, res) => {
  const admin = activeAdmin(req, res);
  if (!admin) return;
  const id = readId(req, res);
  if (id === null || !await reauthenticate(req, res, admin)) return;
  if (!revokePasskey(admin.username, id)) {
    res.status(404).json({ error: "Passkey not found." });
    return;
  }
  auditLog(admin.username, "passkey.revoke", "admin", "ok", { id });
  res.status(204).end();
});

export default router;
