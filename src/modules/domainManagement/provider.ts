import { z } from "zod";

export class DomainManagementError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

const recordKey = {
  name: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9_.*@-]+$/).transform((name) => name.toLowerCase().replace(/\.$/, ""))
    .refine((name) => name === "@" || name.split(".").every((label, i) => (i === 0 && label === "*") || /^[a-z0-9_-]{1,63}$/.test(label)), "Enter @, a wildcard, or a valid DNS record name."),
  type: z.enum(["A", "AAAA", "CNAME", "ALIAS", "MX", "TXT", "NS", "SOA", "SRV", "CAA"]),
};

export const dnsChangeSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("replace"), ...recordKey, ttl: z.number().int().positive().max(2_147_483_647), values: z.array(z.string().min(1).max(4096)).min(1).max(100) }),
  z.object({ operation: z.literal("delete"), ...recordKey }),
]);
export type DnsChange = z.infer<typeof dnsChangeSchema>;
export interface DnsRecordSet { name: string; type: string; ttl: number; values: string[] }

/** Operations are expressed as complete record sets. Providers translate them into their native API calls. */
export interface DnsProvider {
  list(zone: string): Promise<DnsRecordSet[]>;
  apply(zone: string, change: DnsChange): Promise<void>;
}
