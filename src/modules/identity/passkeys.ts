import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON, type WebAuthnCredential,
} from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { getDatabase } from "../../config/database";
import { getActiveAdminUsername } from "./installation";
import { getPasskeyScope, type PasskeyScope } from "./passkeyScope";
import { isSessionLive, issueAuthToken } from "./sessions";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const USER_HANDLE_KEY = "passkey_user_handle";

export interface PasskeyAdmin {
  username: string;
  sessionId: string;
}

interface CredentialRow {
  id: number;
  user_handle: string;
  public_key: Buffer;
  counter: number;
}

interface PasskeySummary {
  id: number;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Ceremony {
  scope: PasskeyScope;
  username: string;
  sessionId: string | null;
}

export function isPasskeyAdminLive(admin: PasskeyAdmin): boolean {
  return admin.username === getActiveAdminUsername() && isSessionLive(admin.sessionId);
}

function isScopeCurrent(scope: PasskeyScope): boolean {
  const current = getPasskeyScope();
  return current?.origin === scope.origin && current.rpId === scope.rpId;
}

function getUserHandle(): string {
  const db = getDatabase();
  const read = db.prepare("SELECT value FROM app_meta WHERE key = ?");
  const existing = read.get(USER_HANDLE_KEY) as { value: string } | undefined;
  if (existing) return existing.value;
  db.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)").run(USER_HANDLE_KEY, randomBytes(32).toString("base64url"));
  return (read.get(USER_HANDLE_KEY) as { value: string }).value;
}

function storeChallenge(challenge: string, { scope, username, sessionId }: Ceremony, name: string | null): void {
  const db = getDatabase();
  const now = Date.now();
  db.prepare("DELETE FROM passkey_challenges WHERE expires_at <= ?").run(now);
  db.prepare(`INSERT INTO passkey_challenges (challenge, username, origin, rp_id, session_id, name, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(challenge, username, scope.origin, scope.rpId, sessionId, name, now + CHALLENGE_TTL_MS);
}

function consumeChallenge(challenge: string, { scope, username, sessionId }: Ceremony): { name: string | null } | undefined {
  // Consume before the verifier awaits, so concurrent or failed submissions cannot reuse it.
  return getDatabase().prepare(`DELETE FROM passkey_challenges
    WHERE challenge = ? AND username = ? AND origin = ? AND rp_id = ? AND session_id IS ? AND expires_at > ?
    RETURNING name`).get(challenge, username, scope.origin, scope.rpId, sessionId, Date.now()) as { name: string | null } | undefined;
}

export function listPasskeys(username: string): PasskeySummary[] {
  return getDatabase().prepare(`SELECT id, name, rp_id AS rpId, created_at AS createdAt, last_used_at AS lastUsedAt
    FROM admin_passkeys WHERE username = ? ORDER BY id`).all(username) as PasskeySummary[];
}

export function hasPasskeys(username: string, scope: PasskeyScope): boolean {
  return !!getDatabase().prepare("SELECT 1 FROM admin_passkeys WHERE username = ? AND rp_id = ? LIMIT 1").get(username, scope.rpId);
}

export async function registrationOptions(
  scope: PasskeyScope, admin: PasskeyAdmin, name: string,
): Promise<PublicKeyCredentialCreationOptionsJSON | null> {
  const db = getDatabase();
  const userHandle = getUserHandle();
  const existing = db.prepare("SELECT credential_id AS id FROM admin_passkeys WHERE username = ? AND rp_id = ?")
    .all(admin.username, scope.rpId) as { id: string }[];
  const options = await generateRegistrationOptions({
    rpName: "Stackport",
    rpID: scope.rpId,
    userName: admin.username,
    userID: Buffer.from(userHandle, "base64url"),
    timeout: CHALLENGE_TTL_MS,
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing,
  });
  return db.transaction(() => {
    if (!isPasskeyAdminLive(admin) || !isScopeCurrent(scope)) return null;
    storeChallenge(options.challenge, { scope, ...admin }, name);
    return options;
  }).immediate();
}

export async function registerPasskey(
  scope: PasskeyScope, admin: PasskeyAdmin, challenge: string, response: RegistrationResponseJSON,
): Promise<boolean> {
  const pending = consumeChallenge(challenge, { scope, ...admin });
  if (!pending?.name) return false;
  const { name } = pending;
  const userHandle = getUserHandle();

  let credential: WebAuthnCredential;
  try {
    if (decodeClientDataJSON(response.response.clientDataJSON).crossOrigin) return false;
    const result = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: scope.origin, expectedRPID: scope.rpId, requireUserVerification: true,
    });
    if (!result.verified) return false;
    credential = result.registrationInfo.credential;
  } catch {
    return false;
  }

  const db = getDatabase();
  return db.transaction(() => {
    if (!isPasskeyAdminLive(admin) || !isScopeCurrent(scope)) return false;
    return db.prepare(`INSERT INTO admin_passkeys (credential_id, username, rp_id, user_handle, name, public_key, counter, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(credential_id) DO NOTHING`)
      .run(credential.id, admin.username, scope.rpId, userHandle, name, Buffer.from(credential.publicKey), credential.counter, new Date().toISOString()).changes === 1;
  }).immediate();
}

export async function authenticationOptions(scope: PasskeyScope, username: string): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
  const options = await generateAuthenticationOptions({
    rpID: scope.rpId, timeout: CHALLENGE_TTL_MS, userVerification: "required",
  });
  const db = getDatabase();
  return db.transaction(() => {
    if (username !== getActiveAdminUsername() || !isScopeCurrent(scope) || !hasPasskeys(username, scope)) return null;
    storeChallenge(options.challenge, { scope, username, sessionId: null }, null);
    return options;
  }).immediate();
}

export async function authenticatePasskey(
  scope: PasskeyScope, username: string, challenge: string, response: AuthenticationResponseJSON,
): Promise<string | null> {
  if (!consumeChallenge(challenge, { scope, username, sessionId: null })) return null;
  const db = getDatabase();
  const credential = db.prepare(`SELECT id, user_handle, public_key, counter FROM admin_passkeys
    WHERE credential_id = ? AND username = ? AND rp_id = ?`).get(response.id, username, scope.rpId) as CredentialRow | undefined;
  if (!credential || response.response?.userHandle !== credential.user_handle) return null;

  let newCounter: number;
  try {
    if (decodeClientDataJSON(response.response.clientDataJSON).crossOrigin) return null;
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: scope.origin, expectedRPID: scope.rpId, requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(credential.public_key), counter: credential.counter },
    });
    if (!result.verified) return null;
    newCounter = result.authenticationInfo.newCounter;
  } catch {
    return null;
  }

  return db.transaction(() => {
    if (username !== getActiveAdminUsername() || !isScopeCurrent(scope)) return null;
    // A revocation or a newer assertion may have committed while verification awaited.
    const updated = db.prepare("UPDATE admin_passkeys SET counter = ?, last_used_at = ? WHERE id = ? AND counter = ?")
      .run(newCounter, new Date().toISOString(), credential.id, credential.counter);
    return updated.changes === 1 ? issueAuthToken(username) : null;
  }).immediate();
}

export function renamePasskey(username: string, id: number, name: string): boolean {
  return getDatabase().prepare("UPDATE admin_passkeys SET name = ? WHERE id = ? AND username = ?").run(name, id, username).changes === 1;
}

export function revokePasskey(username: string, id: number): boolean {
  return getDatabase().prepare("DELETE FROM admin_passkeys WHERE id = ? AND username = ?").run(id, username).changes === 1;
}
