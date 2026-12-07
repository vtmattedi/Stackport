import { z } from "zod";
import { getDatabase } from "../../config/database";
import { decryptSecret } from "../../shared/crypto";
import { Hostinger } from "./hostinger";
import { DomainManagementError } from "./provider";

export const hostingerSettingsSchema = z.object({
  enabled: z.boolean(), credentialId: z.number().int().positive().nullable(), vpsId: z.number().int().positive().nullable(),
  revision: z.number().int().nonnegative(),
}).strict();

export interface TrafficUsage {
  hostname: string; period: string; observedAt: string; incomingBytes: number; outgoingBytes: number; allowanceBytes: number;
  coverage?: { from: string; through: string };
}

interface HostingerSettingsRow {
  credential_id: number | null; secret_enc: string | null; enabled: number; vps_id: number | null; revision: number; usage_json: string | null; usage_error: string | null;
}

interface HostingerSettings { enabled: boolean; credentialId: number | null; hasToken: boolean; vpsId: number | null; revision: number; currentPeriod: string; usage: TrafficUsage | null; usageError: string | null }

export function hostingerSettingsRow(): HostingerSettingsRow {
  return getDatabase().prepare(`SELECT h.credential_id, c.secret_enc, h.enabled, h.vps_id, h.revision, h.usage_json, h.usage_error
    FROM hostinger_settings h LEFT JOIN credentials c ON c.id = h.credential_id AND c.type = 'hostinger'
    WHERE h.id = 1`).get() as HostingerSettingsRow;
}

function hostingerCredential(credentialId: number): string {
  const credential = getDatabase().prepare("SELECT secret_enc FROM credentials WHERE id = ? AND type = 'hostinger'")
    .get(credentialId) as { secret_enc: string } | undefined;
  if (!credential) throw new DomainManagementError(400, "Select a saved Hostinger API token from Credentials.");
  return credential.secret_enc;
}

export function hostingerFromCredential(credentialId: number): Hostinger {
  return new Hostinger(decryptSecret(hostingerCredential(credentialId)));
}

export function getHostingerSettings(): HostingerSettings {
  const row = hostingerSettingsRow();
  const usage = row.usage_json ? JSON.parse(row.usage_json) as TrafficUsage : null;
  const currentPeriod = new Date().toISOString().slice(0, 7);
  return { enabled: Boolean(row.enabled && row.secret_enc), credentialId: row.credential_id, hasToken: !!row.secret_enc,
    vpsId: row.vps_id, revision: row.revision, currentPeriod,
    usage: usage?.coverage && usage.period === currentPeriod ? usage : null, usageError: row.usage_error };
}

export function setHostingerSettings(input: z.infer<typeof hostingerSettingsSchema>): HostingerSettings {
  const { enabled, credentialId, vpsId, revision } = input;
  const db = getDatabase();
  return db.transaction(() => {
    if (hostingerSettingsRow().revision !== revision) throw new DomainManagementError(409, "Hostinger settings changed. Load the current settings before saving.");
    if (enabled && credentialId === null) throw new DomainManagementError(400, "Select a saved Hostinger API token before enabling Hostinger.");
    const rollbackToken = credentialId === null ? null : hostingerCredential(credentialId);
    db.prepare(`UPDATE hostinger_settings SET enabled = ?, credential_id = ?, token_enc = ?, vps_id = ?,
      usage_json = NULL, usage_error = NULL, revision = revision + 1 WHERE id = 1`)
      .run(Number(enabled), credentialId, rollbackToken, vpsId);
    return getHostingerSettings();
  }).immediate();
}

export function activeHostinger(row = hostingerSettingsRow()): { client: Hostinger; revision: number } {
  if (!row.enabled || !row.secret_enc) throw new DomainManagementError(409, "Enable and configure the Hostinger integration first.");
  return { client: new Hostinger(decryptSecret(row.secret_enc)), revision: row.revision };
}
