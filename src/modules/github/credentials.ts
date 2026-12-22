import { getDatabase } from "../../config/database";
import { decryptSecret } from "../../shared/crypto";
import type { InstanceContext } from "../projects/types";

interface VaultGithubCredential { username: string | null; secret_enc: string }

function vaultGithubCredential(id: number | null): VaultGithubCredential | undefined {
  const query = id == null
    ? "SELECT username, secret_enc FROM credentials WHERE type = 'github' AND is_default = 1 LIMIT 1"
    : "SELECT username, secret_enc FROM credentials WHERE id = ? AND type = 'github'";
  return getDatabase().prepare(query).get(...(id == null ? [] : [id])) as VaultGithubCredential | undefined;
}

export function githubTokenFromVault(id: number | null): string | null {
  const credential = vaultGithubCredential(id);
  if (!credential) return null;
  try {
    return decryptSecret(credential.secret_enc);
  } catch {
    return null;
  }
}

/** Writes require a credential assigned to the project. */
export function assignedGithubToken(project: InstanceContext): string | null {
  const id = project.githubCredentialId ?? project.credentialId;
  return id == null ? null : githubTokenFromVault(id);
}

/** Checkouts use the App binding or the project's GitHub credential, falling back to the vault default for unassigned token projects. */
export async function projectGithubCloneCredential(project: InstanceContext): Promise<{ username: string; token: string } | null> {
  if (project.githubAuthMode === "app") {
    const { appTokenForProject } = await import("./binding");
    return { username: "x-access-token", token: await appTokenForProject(project.id) };
  }
  const credential = vaultGithubCredential(project.githubCredentialId || null);
  return credential?.username ? { username: credential.username, token: decryptSecret(credential.secret_enc) } : null;
}
