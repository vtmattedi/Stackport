import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ApiToken } from "../../modules/identity/apiTokens";
import { dnsManager, DNS_WRITE_WARNING, listDnsZones } from "../../modules/domainManagement/manager";
import { dnsChangeSchema, DomainManagementError } from "../../modules/domainManagement/provider";

const zoneId = z.number().int().positive();
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

async function result(operation: () => object | Promise<object>): Promise<CallToolResult> {
  try {
    const data = await operation();
    return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> };
  } catch (error) {
    if (!(error instanceof DomainManagementError)) throw error;
    return { content: [{ type: "text", text: error.message }], isError: true };
  }
}

export function registerDnsTools(server: McpServer, token: ApiToken): void {
  if (token.projectGroup !== null) return;
  if (token.scopes.includes("dns_read")) {
    server.registerTool("stackport_dns_zones", {
      title: "List DNS zones", description: "List managed domains and their DNS management settings.", annotations: readOnly,
    }, () => result(() => ({ zones: listDnsZones() })));
    server.registerTool("stackport_dns_records", {
      title: "List DNS records", description: "Read DNS record sets for an enabled managed zone.", inputSchema: { zoneId }, annotations: readOnly,
    }, ({ zoneId }) => result(async () => ({ records: await dnsManager.list(zoneId) })));
  }
  if (token.scopes.includes("dns_write")) {
    const actor = `token:${token.name}#${token.id}`;
    server.registerTool("stackport_dns_change", {
      title: "Change a DNS record set",
      description: `DESTRUCTIVE: ${DNS_WRITE_WARNING} Request a DNS change for a signed-in administrator to review and apply in Settings → Domains.`,
      inputSchema: { zoneId, change: dnsChangeSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, ({ zoneId, change }) => result(() => dnsManager.preview(zoneId, actor, change, token.scopes.includes("dns_read"), token.id)));
  }
}
