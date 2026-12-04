import crypto from "crypto";
import { getDatabase } from "../../config/database";

/** Scopes a token can carry. `write` lets it deploy, roll back, restart and stop projects
 *  over MCP (S5), within its project group; it includes everything `read` allows.
 *
 *  `status` is for the live status stream (a WebSocket that only ever sends data out) and is separate on purpose: it does not include `read`,
 *  so a stream token cannot call MCP, and a `read` or `write` token cannot open the stream. Within a project group it sees only that group.
 *
 *  `logs` is an add-on to a `read` or `write` token, chosen when it is created: it adds the container-log tool (transports/mcp/logTools.ts). Logs are
 *  what an app prints, which can be anything, so a token has no access to them unless it was made with it; existing tokens gain nothing. */
export const API_TOKEN_SCOPES = ["read", "write", "status", "logs", "action_logs", "dns_read", "dns_write"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

const TOKEN_PREFIX = "spk_";
const MAX_NAME_LENGTH = 80;
/** last_used_at is written at most this often per token, not on every request. */
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

export interface ApiToken {
  id: number;
  name: string;
  /** The first characters of the token, so the admin can tell tokens apart. */
  prefix: string;
  scopes: ApiTokenScope[];
  /** A `write` or `status` token acts on (or sees) only the projects in this group; null means every project. */
  projectGroup: string | null;
  /** Set for a token an OAuth client holds; the admin manages those under "Connected apps", not as API tokens. */
  oauthClientId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

interface ApiTokenRow {
  id: number;
  name: string;
  token_hash: string;
  prefix: string;
  scopes: string;
  project_group?: string | null;
  oauth_client_id?: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export class ApiTokenError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function parseScopes(raw: string): ApiTokenScope[] {
  return raw.split(",").filter((s): s is ApiTokenScope => (API_TOKEN_SCOPES as readonly string[]).includes(s));
}

function rowToToken(row: ApiTokenRow): ApiToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: parseScopes(row.scopes),
    projectGroup: row.project_group ?? null,
    oauthClientId: row.oauth_client_id ?? null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

export function createApiToken(input: { name: unknown; expiresInDays?: unknown; scope?: unknown; projectGroup?: unknown; logs?: unknown; actionLogs?: unknown; dnsReadConfirmed?: unknown; dnsWriteConfirmed?: unknown }): { token: string; record: ApiToken } {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new ApiTokenError(400, `name is required and at most ${MAX_NAME_LENGTH} characters`);
  }
  let expiresAt: string | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const days = input.expiresInDays;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650) {
      throw new ApiTokenError(400, "expiresInDays must be a whole number of days from 1 to 3650, or null for no expiry");
    }
    expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  }

  const scope = input.scope ?? "read";
  if (scope !== "read" && scope !== "write" && scope !== "status") throw new ApiTokenError(400, 'scope must be "read", "write" or "status"');
  if (input.logs !== undefined && typeof input.logs !== "boolean") throw new ApiTokenError(400, "logs must be true or false");
  if (input.actionLogs !== undefined && typeof input.actionLogs !== "boolean") throw new ApiTokenError(400, "actionLogs must be true or false");
  if (input.dnsReadConfirmed !== undefined && typeof input.dnsReadConfirmed !== "boolean") throw new ApiTokenError(400, "dnsReadConfirmed must be true or false");
  if (input.dnsWriteConfirmed !== undefined && typeof input.dnsWriteConfirmed !== "boolean") throw new ApiTokenError(400, "dnsWriteConfirmed must be true or false");
  const dnsRead = input.dnsReadConfirmed === true;
  const dnsWrite = input.dnsWriteConfirmed === true;
  if ((dnsRead || dnsWrite) && (scope === "status" || input.projectGroup)) throw new ApiTokenError(400, "DNS permissions require an instance-wide MCP token.");
  const logs = input.logs === true;
  const actionLogs = input.actionLogs === true;
  if ((logs || actionLogs) && scope === "status") throw new ApiTokenError(400, "log access only applies to read and write tokens");
  let projectGroup: string | null = null;
  if (input.projectGroup !== undefined && input.projectGroup !== null && input.projectGroup !== "") {
    if (typeof input.projectGroup !== "string" || input.projectGroup.length > MAX_NAME_LENGTH) {
      throw new ApiTokenError(400, `projectGroup must be a group name of at most ${MAX_NAME_LENGTH} characters, or empty for every project`);
    }
    if (scope === "read" && !logs && !actionLogs) throw new ApiTokenError(400, "projectGroup only applies to write, status and log tokens");
    projectGroup = input.projectGroup;
  }

  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  const db = getDatabase();
  const result = db.prepare(
    "INSERT INTO api_tokens (name, token_hash, prefix, scopes, project_group, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(name, hashToken(token), token.slice(0, TOKEN_PREFIX.length + 6), `${scope === "write" ? "read,write" : scope}${logs ? ",logs" : ""}${actionLogs ? ",action_logs" : ""}${dnsRead ? ",dns_read" : ""}${dnsWrite ? ",dns_write" : ""}`, projectGroup, new Date().toISOString(), expiresAt);
  const row = db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(result.lastInsertRowid) as ApiTokenRow;
  return { token, record: rowToToken(row) };
}

/** The token an OAuth client uses on /mcp: short-lived, with the scopes the admin approved. */
export function issueOAuthAccessToken(input: { clientId: string; clientName: string; scopes: ApiTokenScope[]; projectGroup: string | null; ttlSeconds: number }): { token: string; record: ApiToken } {
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  const db = getDatabase();
  const name = `OAuth: ${input.clientName}`.slice(0, MAX_NAME_LENGTH);
  const result = db.prepare(
    "INSERT INTO api_tokens (name, token_hash, prefix, scopes, project_group, oauth_client_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(name, hashToken(token), token.slice(0, TOKEN_PREFIX.length + 6), input.scopes.join(","), input.projectGroup, input.clientId, new Date().toISOString(), new Date(Date.now() + input.ttlSeconds * 1000).toISOString());
  const row = db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(result.lastInsertRowid) as ApiTokenRow;
  return { token, record: rowToToken(row) };
}

export function hashApiTokenValue(raw: string): string {
  return hashToken(raw);
}

/** Tokens an admin created by hand. OAuth access tokens are short-lived and listed as connected apps instead. */
export function listApiTokens(): ApiToken[] {
  const rows = getDatabase().prepare("SELECT * FROM api_tokens WHERE oauth_client_id IS NULL ORDER BY id DESC").all() as ApiTokenRow[];
  return rows.map(rowToToken);
}

/** Revoked tokens stay listed (with revokedAt) so the admin can see what existed. */
export function revokeApiToken(id: number): boolean {
  const result = getDatabase()
    .prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(new Date().toISOString(), id);
  return result.changes > 0;
}

/** The token's record when it is valid (known, not revoked, not expired) and carries
 *  `scope`; otherwise null. Lookup is by hash, so the raw token is never compared. */
export function verifyApiToken(raw: string, scope: ApiTokenScope): ApiToken | null {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const db = getDatabase();
  const row = db.prepare("SELECT * FROM api_tokens WHERE token_hash = ?").get(hashToken(raw)) as ApiTokenRow | undefined;
  if (!row || row.revoked_at) return null;
  const now = Date.now();
  if (row.expires_at && Date.parse(row.expires_at) <= now) return null;
  const record = rowToToken(row);
  if (!record.scopes.includes(scope)) return null;

  if (!row.last_used_at || now - Date.parse(row.last_used_at) > LAST_USED_WRITE_INTERVAL_MS) {
    db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.id);
  }
  return record;
}

/** Whether a token that was valid when a connection opened still is: not revoked, not expired. Reads only (no last-used write), so a stream can check it often. */
export function isApiTokenActive(id: number): boolean {
  const row = getDatabase().prepare("SELECT expires_at, revoked_at FROM api_tokens WHERE id = ?").get(id) as { expires_at: string | null; revoked_at: string | null } | undefined;
  if (!row || row.revoked_at) return false;
  return !row.expires_at || Date.parse(row.expires_at) > Date.now();
}
