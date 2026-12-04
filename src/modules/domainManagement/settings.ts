import { z } from "zod";
import { getDatabase } from "../../config/database";
import { decryptSecret, encryptSecret } from "../../shared/crypto";
import { Hostinger } from "./hostinger";
import { DomainManagementError } from "./provider";

export const hostingerSettingsSchema = z.object({
  enabled: z.boolean(), token: z.string().trim().min(1).max(4096).nullable().optional(), vpsId: z.number().int().positive().nullable(),
});

export interface TrafficUsage {
  hostname: string; period: string; observedAt: string; incomingBytes: number; outgoingBytes: number; allowanceBytes: number;
  coverage?: { from: string; through: string };
}

interface HostingerSettingsRow {
  token_enc: string | null; enabled: number; vps_id: number | null; revision: number; usage_json: string | null; usage_error: string | null;
}

interface HostingerSettings { enabled: boolean; hasToken: boolean; vpsId: number | null; currentPeriod: string; usage: TrafficUsage | null; usageError: string | null }

export function hostingerSettingsRow(): HostingerSettingsRow {
  return getDatabase().prepare("SELECT * FROM hostinger_settings WHERE id = 1").get() as HostingerSettingsRow;
}

export function getHostingerSettings(): HostingerSettings {
  const row = hostingerSettingsRow();
  const usage = row.usage_json ? JSON.parse(row.usage_json) as TrafficUsage : null;
  const currentPeriod = new Date().toISOString().slice(0, 7);
  return { enabled: Boolean(row.enabled), hasToken: !!row.token_enc, vpsId: row.vps_id, currentPeriod,
    usage: usage?.coverage && usage.period === currentPeriod ? usage : null, usageError: row.usage_error };
}

export function setHostingerSettings(input: z.infer<typeof hostingerSettingsSchema>): HostingerSettings {
  const existing = hostingerSettingsRow();
  const token = input.token === undefined ? existing.token_enc : input.token ? encryptSecret(input.token) : null;
  if (input.enabled && !token) throw new DomainManagementError(400, "Enter a Hostinger API token before enabling the integration.");
  getDatabase().prepare(`UPDATE hostinger_settings SET enabled = ?, token_enc = ?, vps_id = ?,
    usage_json = NULL, usage_error = NULL, revision = revision + 1 WHERE id = 1`).run(Number(input.enabled), token, input.vpsId);
  return getHostingerSettings();
}

export function activeHostinger(): { client: Hostinger; revision: number } {
  const row = hostingerSettingsRow();
  if (!row.enabled || !row.token_enc) throw new DomainManagementError(409, "Enable and configure the Hostinger integration first.");
  return { client: new Hostinger(decryptSecret(row.token_enc)), revision: row.revision };
}
