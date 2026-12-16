import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import app from "../src/app";
import { closeDatabase, getDatabase, initializeDatabase } from "../src/config/database";
import { createRecoveryCredential, markInitialized } from "../src/modules/identity/installation";
import { parsePasskeyScope } from "../src/modules/identity/passkeyScope";
import { issueAuthToken } from "../src/modules/identity/sessions";
import { setNginxAppConfig } from "../src/modules/ingress/nginx/appConfig";

const rpId = "admin.example.test";
const origin = `https://${rpId}`;
const username = "test-admin";
const currentPassword = "test administrator password";
let server: Server;
let base: string;

before(async () => {
  initializeDatabase();
  markInitialized(username, await bcrypt.hash(currentPassword, 4));
  setNginxAppConfig({ enabled: true, domain: rpId, useSsl: true });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}/api`;
});

after(async () => {
  try {
    if (server) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  } finally {
    closeDatabase();
  }
});

function client(ip: number, session?: string) {
  return (path: string, method = "GET", body?: unknown, headers?: Record<string, string>) => fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "stackport",
      "X-Forwarded-Proto": "https",
      "X-Forwarded-For": `192.0.2.${ip}`,
      Origin: origin,
      ...(session ? { Cookie: session } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function adminSession(): string {
  return `stackport_session=${issueAuthToken(username)}`;
}

async function read<T>(res: Response, status = 200): Promise<T> {
  if (res.status !== status) assert.fail(`Expected ${status}, received ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

function hash(data: string | Buffer) {
  return createHash("sha256").update(data).digest();
}

// A test authenticator uses an ephemeral ES256 key and real WebAuthn assertion signatures.
function authenticator() {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = key.publicKey.export({ format: "jwk" });
  assert(jwk.x && jwk.y);
  const publicKey = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")],
  ]));
  const credentialId = randomBytes(32);
  const id = credentialId.toString("base64url");
  let userHandle: string;
  let counter = 0;

  return {
    id,
    register(options: PublicKeyCredentialCreationOptionsJSON, clientOrigin = origin) {
      userHandle = options.user.id;
      const length = Buffer.alloc(2);
      length.writeUInt16BE(credentialId.length);
      const authData = Buffer.concat([hash(options.rp.id ?? rpId), Buffer.from([0x45]), Buffer.alloc(20), length, credentialId, publicKey]);
      const attestation = new Map<string, string | Uint8Array | Map<string, never>>([
        ["fmt", "none"], ["authData", authData], ["attStmt", new Map<string, never>()],
      ]);
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", origin: clientOrigin, challenge: options.challenge }));
      return {
        id, rawId: id, type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: clientData.toString("base64url"),
          attestationObject: Buffer.from(isoCBOR.encode(attestation)).toString("base64url"),
        },
      };
    },
    assertion(options: PublicKeyCredentialRequestOptionsJSON, changes: {
      origin?: string; challenge?: string; rpId?: string; verified?: boolean; handle?: string; crossOrigin?: boolean;
    } = {}) {
      const count = Buffer.alloc(4);
      count.writeUInt32BE(++counter);
      const data = Buffer.concat([hash(changes.rpId ?? options.rpId ?? rpId), Buffer.from([changes.verified === false ? 0x01 : 0x05]), count]);
      const clientData = Buffer.from(JSON.stringify({
        type: "webauthn.get", origin: changes.origin ?? origin, challenge: changes.challenge ?? options.challenge,
        crossOrigin: changes.crossOrigin ?? false,
      }));
      const signature = sign("sha256", Buffer.concat([data, hash(clientData)]), key.privateKey);
      return {
        id, rawId: id, type: "public-key", clientExtensionResults: {},
        response: {
          authenticatorData: data.toString("base64url"),
          clientDataJSON: clientData.toString("base64url"),
          signature: signature.toString("base64url"),
          userHandle: changes.handle ?? userHandle,
        },
      };
    },
  };
}

const registerOptions = (request: ReturnType<typeof client>, name = "Security key") =>
  request("/auth/passkeys/register/options", "POST", { name, currentPassword }).then((res) => read<PublicKeyCredentialCreationOptionsJSON>(res));

const loginOptions = (request: ReturnType<typeof client>) =>
  request("/auth/passkeys/login/options", "POST").then((res) => read<PublicKeyCredentialRequestOptionsJSON>(res));

async function enroll(request: ReturnType<typeof client>, name?: string) {
  const key = authenticator();
  const options = await registerOptions(request, name);
  const res = await request("/auth/passkeys/register/verify", "POST", { challenge: options.challenge, response: key.register(options) });
  if (res.status !== 204) assert.fail(await res.text());
  return key;
}

test("passkey scope accepts one configured origin and a matching RP ID", () => {
  assert.deepEqual(parsePasskeyScope(origin, ""), { origin, rpId });
  assert.deepEqual(parsePasskeyScope(`${origin}:8443`, "example.test"), { origin: `${origin}:8443`, rpId: "example.test" });
  assert.deepEqual(parsePasskeyScope("http://localhost:5173", ""), { origin: "http://localhost:5173", rpId: "localhost" });
  assert.equal(parsePasskeyScope("http://admin.example.test", ""), null);
  assert.equal(parsePasskeyScope("https://192.0.2.5", ""), null);
  assert.equal(parsePasskeyScope(`${origin}/settings`, ""), null);
  assert.equal(parsePasskeyScope(origin, "other.example.test"), null);
  assert.equal(parsePasskeyScope("https://tenant.github.io", "github.io"), null);
});

test("enrolls multiple passkeys, lists metadata, and reauthenticates to rename or revoke", async () => {
  const guest = client(11);
  const admin = client(11, adminSession());
  assert.equal((await guest("/auth/passkeys")).status, 401);
  assert.equal((await guest("/auth/passkeys/register/options", "POST", { name: "Key", currentPassword })).status, 401);
  assert.equal((await admin("/auth/passkeys/register/options", "POST", { name: "Key", currentPassword: "incorrect" })).status, 403);
  const key = await enroll(admin, "Laptop");
  const options = await registerOptions(admin, "Hardware key");
  assert.equal(options.authenticatorSelection?.residentKey, "required");
  assert.equal(options.authenticatorSelection?.userVerification, "required");
  assert(options.excludeCredentials?.some(({ id }) => id === key.id));
  const second = authenticator();
  assert.equal((await admin("/auth/passkeys/register/verify", "POST", { challenge: options.challenge, response: second.register(options) })).status, 204);

  const { passkeys } = await read<{ passkeys: { id: number; name: string }[] }>(await admin("/auth/passkeys"));
  const first = passkeys.find(({ name }) => name === "Laptop");
  assert(first);
  assert.deepEqual(Object.keys(first).sort(), ["createdAt", "id", "lastUsedAt", "name", "rpId"]);
  const path = `/auth/passkeys/${first.id}`;
  assert.equal((await admin(path, "PATCH", { name: "Desk", currentPassword: "incorrect" })).status, 403);
  assert.equal((await admin(path, "PATCH", { name: "Desk", currentPassword })).status, 204);
  const renamed = await read<{ passkeys: { name: string }[] }>(await admin("/auth/passkeys"));
  assert(renamed.passkeys.some(({ name }) => name === "Desk"));
  assert.equal((await admin(path, "DELETE", { currentPassword }, { "X-Requested-With": "" })).status, 403);
  assert.equal((await admin(path, "DELETE", { currentPassword: "incorrect" })).status, 403);
  assert.equal((await admin(path, "DELETE", { currentPassword })).status, 204);

  const assertionOptions = await loginOptions(guest);
  assert.equal((await guest("/auth/passkeys/login/verify", "POST", {
    challenge: assertionOptions.challenge, response: key.assertion(assertionOptions),
  })).status, 401);
});

test("registration challenges are one-use, bound to the password-confirmed session, and verify origin", async () => {
  const admin = client(12, adminSession());
  const otherSession = client(12, adminSession());
  const key = authenticator();
  const options = await registerOptions(admin);
  const valid = { challenge: options.challenge, response: key.register(options) };
  assert.equal((await otherSession("/auth/passkeys/register/verify", "POST", valid)).status, 400);
  assert.equal((await admin("/auth/passkeys/register/verify", "POST", valid)).status, 204);
  assert.equal((await admin("/auth/passkeys/register/verify", "POST", valid)).status, 400);

  const fresh = await registerOptions(admin);
  const newKey = authenticator();
  const invalid = { challenge: fresh.challenge, response: newKey.register(fresh, "https://other.example.test") };
  assert.equal((await admin("/auth/passkeys/register/verify", "POST", invalid)).status, 400);
  const retried = { challenge: fresh.challenge, response: newKey.register(fresh) };
  assert.equal((await admin("/auth/passkeys/register/verify", "POST", retried)).status, 400);
});

test("passkey login creates a normal cookie session and accepts a challenge only once concurrently", async () => {
  const key = await enroll(client(13, adminSession()));
  const guest = client(13);
  assert.deepEqual(await read(await guest("/auth/passkeys/status")), { origin });
  assert.deepEqual(await read(await guest("/auth/passkeys/status", "GET", undefined, { "X-Forwarded-Proto": "http" })), { origin: null });
  const options = await loginOptions(guest);
  assert.equal(options.userVerification, "required");
  assert.equal(options.allowCredentials?.length ?? 0, 0);
  const assertion = { challenge: options.challenge, response: key.assertion(options) };
  const attempts = await Promise.all([
    guest("/auth/passkeys/login/verify", "POST", assertion),
    guest("/auth/passkeys/login/verify", "POST", assertion),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 401]);
  const successful = attempts.find(({ ok }) => ok);
  assert(successful);
  const cookie = successful.headers.get("Set-Cookie");
  assert(cookie);
  assert(cookie.includes("HttpOnly") && cookie.includes("SameSite=Strict") && cookie.includes("Secure"));
  assert.equal((await read<{ token?: string }>(successful)).token, undefined);
  const signedIn = client(13, cookie.split(";")[0]);
  assert.equal((await signedIn("/auth/passkeys")).status, 200);
  assert.equal((await signedIn("/auth/logout", "POST")).status, 204);
  assert.equal((await signedIn("/auth/passkeys")).status, 401);
});

test("login rejects stale or mismatched challenges, origins, RP IDs, handles, signatures and missing verification", async () => {
  const key = await enroll(client(14, adminSession()));
  const guest = client(14);
  assert.equal((await guest("/auth/passkeys/login/options", "POST", {}, { Origin: "https://other.example.test" })).status, 403);

  const expired = await loginOptions(guest);
  getDatabase().prepare("UPDATE passkey_challenges SET expires_at = 0 WHERE challenge = ?").run(expired.challenge);
  const disallowed = [
    { challenge: randomBytes(32).toString("base64url") },
    { origin: "https://other.example.test" },
    { rpId: "other.example.test" },
    { handle: randomBytes(32).toString("base64url") },
    { crossOrigin: true },
    { verified: false },
  ];
  assert.equal((await guest("/auth/passkeys/login/verify", "POST", { challenge: expired.challenge, response: key.assertion(expired) })).status, 401);
  for (const changes of disallowed) {
    const options = await loginOptions(guest);
    assert.equal((await guest("/auth/passkeys/login/verify", "POST", {
      challenge: options.challenge, response: key.assertion(options, changes),
    })).status, 401, JSON.stringify(changes));
  }
  const options = await loginOptions(guest);
  const response = key.assertion(options);
  response.response.signature = randomBytes(64).toString("base64url");
  const badSignature = await guest("/auth/passkeys/login/verify", "POST", { challenge: options.challenge, response });
  assert.equal(badSignature.status, 401);
  assert.equal(badSignature.headers.get("Set-Cookie"), null);
  assert.equal((await guest("/auth/login", "POST", { username, password: currentPassword })).status, 200);
});

test("administrator recovery revokes all passkeys and pending challenges even when the username stays the same", async () => {
  const guest = client(15);
  const admin = client(15, adminSession());
  const key = await enroll(admin);
  const pending = await loginOptions(guest);
  const recovery = createRecoveryCredential();
  const { token } = await read<{ token: string }>(await guest("/setup/login", "POST", recovery));
  assert.equal((await guest("/setup/recovery", "POST", { username, password: "new test administrator password" },
    { Authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await admin("/auth/passkeys")).status, 401);
  assert.deepEqual(await read(await guest("/auth/passkeys/status")), { origin: null });
  assert.equal((await guest("/auth/passkeys/login/verify", "POST", { challenge: pending.challenge, response: key.assertion(pending) })).status, 401);
  assert.equal((await guest("/auth/login", "POST", { username, password: "new test administrator password" })).status, 200);
});
