import type { Request, Response } from "express";
import { config } from "../../config/env";
import { auditLog } from "../../shared/logger";
import { buildSessionCookie, CLIENT_HEADER, CLIENT_HEADER_VALUE } from "./sessionCookie";

export function sendLoginSession(req: Request, res: Response, username: string, token: string, method?: "passkey"): void {
  auditLog(username, "login", "admin", "ok", { ip: req.ip, ...(method ? { method } : {}) });
  res.append("Set-Cookie", buildSessionCookie(token, { secure: req.secure, maxAgeSeconds: config.sessionIdleHours * 3600 }));
  // The web app uses the cookie. Scripts without the client header receive a bearer token.
  const fromWebApp = req.get(CLIENT_HEADER) === CLIENT_HEADER_VALUE;
  res.json({ ...(fromWebApp ? {} : { token }), expiresInHours: config.sessionIdleHours, maxHours: config.sessionMaxHours });
}
