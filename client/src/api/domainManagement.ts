export interface DnsZone { id: number; name: string; enabled: boolean; provider: string | null }
export interface DnsRecord { name: string; type: string; ttl: number; values: string[] }
export type DnsChange = ({ operation: "replace" } & DnsRecord) | { operation: "delete"; name: string; type: string };
export interface DnsPreview { confirmationId: string; domain: string; previous: DnsRecord | null; change: DnsChange; warning: string }
export interface DnsApproval extends DnsPreview { zoneId: number; requestedBy: string; expiresAt: number }
export interface HostingerSettings {
  enabled: boolean; credentialId: number | null; hasToken: boolean; vpsId: number | null; revision: number; currentPeriod: string; usageError: string | null;
  usage: { hostname: string; period: string; observedAt: string; incomingBytes: number; outgoingBytes: number; allowanceBytes: number; coverage?: { from: string; through: string } } | null;
}
export type HostingerConfiguration = Pick<HostingerSettings, "enabled" | "credentialId" | "vpsId" | "revision">;
export interface HostingerVps { id: number; hostname?: string | null }
export interface DomainSearchResult { domain: string | null; is_available: boolean; is_premium: boolean; restriction?: string | null }
export interface VerificationResult { domain: string; is_accessible: boolean; txt_to_verify?: string | null }
