import { z } from "zod";
import { DomainManagementError, type DnsChange, type DnsProvider, type DnsRecordSet } from "./provider";

const records = z.array(z.object({ name: z.string(), type: z.string(), ttl: z.number(), records: z.array(z.object({ content: z.string() })) }));
const verification = z.object({ domain: z.string(), is_accessible: z.boolean(), txt_to_verify: z.string().nullable().optional() });
const availability = z.array(z.object({ domain: z.string().nullable(), is_available: z.boolean(), is_premium: z.boolean(), restriction: z.string().nullable().optional() }));
const traffic = z.object({ unit: z.literal("bytes"), usage: z.record(z.string(), z.number().nonnegative()) });
const metrics = z.object({ incoming_traffic: traffic.nullable(), outgoing_traffic: traffic.nullable() });
const server = z.object({ bandwidth: z.number().positive(), hostname: z.string() });
const virtualMachines = z.array(z.object({ id: z.number().int().positive(), hostname: z.string().nullish() }));

export class Hostinger implements DnsProvider {
  constructor(private readonly token: string, private readonly fetcher: typeof fetch = fetch) {}

  private async request<T>(path: string, schema: z.ZodType<T>, method = "GET", body?: object): Promise<T> {
    try {
      const response = await this.fetcher(`https://developers.hostinger.com${path}`, {
        method, redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new DomainManagementError(response.status === 404 ? 404 : response.status === 429 ? 503 : 502, `Hostinger returned HTTP ${response.status}.`);
      const content = await response.text();
      const value = content.trim() ? JSON.parse(content) as unknown : null;
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw new DomainManagementError(502, "Hostinger returned an unexpected response.");
      return parsed.data;
    } catch (error) {
      if (error instanceof DomainManagementError) throw error;
      throw new DomainManagementError(502, "Could not complete the Hostinger request.");
    }
  }

  async list(zone: string): Promise<DnsRecordSet[]> {
    const sets = await this.request(`/api/dns/v1/zones/${encodeURIComponent(zone)}`, records);
    return sets.map(({ name, type, ttl, records: values }) => ({ name, type, ttl, values: values.map(({ content }) => content) }));
  }

  async apply(zone: string, change: DnsChange): Promise<void> {
    const path = `/api/dns/v1/zones/${encodeURIComponent(zone)}`;
    const { name, type } = change;
    if (change.operation === "delete") {
      await this.request(path, z.unknown(), "DELETE", { filters: [{ name, type }] });
    } else {
      await this.request(path, z.unknown(), "PUT", { overwrite: true, zone: [{ name, type, ttl: change.ttl, records: change.values.map((content) => ({ content })) }] });
    }
  }

  verify(zone: string): Promise<z.infer<typeof verification>> {
    return this.request("/api/hosting/v1/domains/verify-ownership", verification, "POST", { domain: zone });
  }

  search(domain: string, tlds: string[]): Promise<z.infer<typeof availability>> {
    return this.request("/api/domains/v1/availability", availability, "POST", { domain, tlds });
  }

  vps(id: number): Promise<z.infer<typeof server>> { return this.request(`/api/vps/v1/virtual-machines/${id}`, server); }

  listVps(): Promise<z.infer<typeof virtualMachines>> {
    return this.request("/api/vps/v1/virtual-machines", virtualMachines);
  }

  usage(id: number, from: Date, to: Date): Promise<z.infer<typeof metrics>> {
    const query = new URLSearchParams({ date_from: from.toISOString(), date_to: to.toISOString() });
    return this.request(`/api/vps/v1/virtual-machines/${id}/metrics?${query}`, metrics);
  }
}
