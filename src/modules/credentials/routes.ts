import { Router, Request, Response } from "express";
import { getDatabase } from "../../config/database";
import { requireAuth } from "../identity/middleware/session";
import { auditLog } from "../../shared/logger";
import { encryptSecret } from "../../shared/crypto";
import { rowToCredential, type CredentialRow } from "./types";

const router = Router();

const ALIAS_RE = /^[a-zA-Z0-9_-]+$/;
const HEADER_RE = /^[A-Za-z0-9-]+$/;

router.get("/", requireAuth, (req: Request, res: Response): void => {
  const db = getDatabase();
  const rows = db
    .prepare("SELECT * FROM credentials ORDER BY alias ASC")
    .all() as CredentialRow[];
  const credentials = rows.map(rowToCredential);
  if (req.query["include"] !== "usage") { res.json(credentials); return; }

  const links = db.prepare(`
    SELECT credential_id AS credentialId, 'project' AS kind, name, id AS projectId FROM projects WHERE credential_id IS NOT NULL
    UNION SELECT github_credential_id, 'project', name, id FROM projects WHERE github_credential_id IS NOT NULL
    UNION SELECT c.id, 'project', p.name, p.id FROM projects AS p
      JOIN credentials AS c ON c.type = 'github' AND c.is_default = 1 AND c.username <> ''
      WHERE p.source_type = 'github' AND p.github_repo <> '' AND p.github_auth_mode IS NOT 'app' AND p.github_credential_id IS NULL
    UNION ALL SELECT credential_id, 'email', 'Email notifications', NULL FROM notification_config WHERE credential_id IS NOT NULL
    UNION ALL SELECT credential_id, 'poller', 'GitHub poller', NULL FROM github_poller_config WHERE credential_id IS NOT NULL
    UNION ALL SELECT credential_id, 'hostinger', 'Hostinger integration', NULL FROM hostinger_settings WHERE credential_id IS NOT NULL
    UNION ALL SELECT b2_credential_id, 'backup', 'Backup destination', NULL FROM scheduled_backup_settings WHERE b2_credential_id IS NOT NULL
    UNION ALL SELECT credential_id, 'webhook', slug, NULL FROM webhooks WHERE credential_id IS NOT NULL
    ORDER BY name
  `).all() as { credentialId: number; kind: string; name: string; projectId: number | null }[];
  const byCredential = new Map<number, Omit<(typeof links)[number], "credentialId">[]>();
  for (const { credentialId, ...link } of links) {
    const known = byCredential.get(credentialId);
    if (known) known.push(link);
    else byCredential.set(credentialId, [link]);
  }
  res.json(credentials.map((credential) => ({ ...credential, uses: byCredential.get(credential.id) ?? [] })));
});

router.post("/", requireAuth, (req: Request, res: Response): void => {
  const { alias, type, username, headerName, secret, description } = req.body as Record<string, unknown>;

  if (
    typeof alias !== "string" ||
    !ALIAS_RE.test(alias) ||
    alias.length === 0 ||
    alias.length > 64
  ) {
    res.status(400).json({ error: "alias must be 1-64 alphanumeric/underscore/hyphen characters" });
    return;
  }

  const credentialType = type === "github" || type === "webhook" || type === "api_key" || type === "backblaze_b2" || type === "hostinger" ? type : null;
  if (!credentialType) {
    res.status(400).json({ error: "Unsupported credential type" });
    return;
  }

  const usernameVal = typeof username === "string" && username.trim() ? username.trim().slice(0, credentialType === "backblaze_b2" ? 256 : 100) : null;
  const headerVal = typeof headerName === "string" && headerName.trim() ? headerName.trim().slice(0, 100) : null;

  if (credentialType === "github" && !usernameVal) {
    res.status(400).json({ error: "username is required for GitHub credentials" });
    return;
  }
  if (credentialType === "backblaze_b2" && (!usernameVal || typeof username !== "string" || username.trim().length > 256)) {
    res.status(400).json({ error: "Enter the Backblaze B2 application key ID" });
    return;
  }

  if (credentialType === "webhook" && (!headerVal || !HEADER_RE.test(headerVal))) {
    res.status(400).json({ error: "headerName is required for webhook credentials" });
    return;
  }

  if (typeof secret !== "string" || secret.trim().length === 0 || (credentialType === "backblaze_b2" && secret.trim().length > 1024)) {
    res.status(400).json({ error: "secret is required" });
    return;
  }

  const desc =
    typeof description === "string" && description.trim().length > 0
      ? description.trim().slice(0, 200)
      : null;

  const db = getDatabase();
  if (db.prepare("SELECT id FROM credentials WHERE alias = ?").get(alias)) {
    res.status(409).json({ error: "A credential with that alias already exists" });
    return;
  }

  const now = new Date().toISOString();
  const result = db
    .prepare(
      "INSERT INTO credentials (type, alias, username, header_name, secret_enc, is_default, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(credentialType, alias, credentialType === "github" || credentialType === "backblaze_b2" ? usernameVal : null, credentialType === "webhook" ? headerVal : null, encryptSecret(secret.trim()), 0, desc, now, now);

  const saved = db
    .prepare("SELECT * FROM credentials WHERE id = ?")
    .get(result.lastInsertRowid) as CredentialRow;

  auditLog(req.user ?? "unknown", "credential.create", alias, "ok");
  res.status(201).json(rowToCredential(saved));
});

router.post("/:id/default", requireAuth, (req: Request<{ id: string }>, res: Response): void => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const db = getDatabase();
  const row = db.prepare("SELECT * FROM credentials WHERE id = ? AND type = 'github'").get(id) as CredentialRow | undefined;
  if (!row) { res.status(404).json({ error: "GitHub credential not found" }); return; }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare("UPDATE credentials SET is_default = 0, updated_at = ? WHERE type = 'github'").run(now);
    db.prepare("UPDATE credentials SET is_default = 1, updated_at = ? WHERE id = ?").run(now, id);
  });
  tx();

  const saved = db.prepare("SELECT * FROM credentials WHERE id = ?").get(id) as CredentialRow;
  auditLog(req.user ?? "unknown", "credential.default", row.alias, "ok");
  res.json(rowToCredential(saved));
});

router.delete("/default", requireAuth, (req: Request, res: Response): void => {
  getDatabase().prepare("UPDATE credentials SET is_default = 0, updated_at = ? WHERE type = 'github'").run(new Date().toISOString());
  auditLog(req.user ?? "unknown", "credential.default.clear", "github", "ok");
  res.status(204).send();
});

router.delete("/:id", requireAuth, (req: Request<{ id: string }>, res: Response): void => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const db = getDatabase();
  const row = db.prepare("SELECT * FROM credentials WHERE id = ?").get(id) as CredentialRow | undefined;
  if (!row) { res.status(404).json({ error: "Credential not found" }); return; }
  if (row.type === "backblaze_b2" && db.prepare("SELECT 1 FROM scheduled_backup_settings WHERE b2_credential_id = ?").get(id)) {
    res.status(409).json({ error: "Disconnect or replace this backup provider credential before deleting it." });
    return;
  }
  if (row.type === "hostinger" && db.prepare("SELECT 1 FROM hostinger_settings WHERE credential_id = ?").get(id)) {
    res.status(409).json({ error: "Disconnect or replace this credential in the Hostinger integration before deleting it." });
    return;
  }

  // Detach any projects using this credential before deletion
  db.prepare("UPDATE projects SET credential_id = NULL WHERE credential_id = ?").run(id);
  db.prepare("UPDATE projects SET github_credential_id = NULL WHERE github_credential_id = ?").run(id);
  db.prepare("DELETE FROM credentials WHERE id = ?").run(id);

  auditLog(req.user ?? "unknown", "credential.delete", row.alias, "ok");
  res.status(204).send();
});

export default router;
