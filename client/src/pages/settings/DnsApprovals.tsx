import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { DnsPreview } from "../../api/domainManagement";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";

export function useApproveDnsChange() {
  const confirm = useConfirm();
  const queries = useQueryClient();
  return async (zoneId: number, preview: DnsPreview) => {
    const { change, previous } = preview;
    const record = `${change.name} ${change.type}`;
    if (!(await confirm({ title: `${change.operation === "delete" ? "Delete" : "Replace"} ${record} on ${preview.domain}?`,
      description: preview.warning, body: <Stack gap={2}>
        <span className="break-all">Current values {previous ? `${previous.values.join(", ")} (TTL ${previous.ttl}s)` : "none"}</span>
        <span className="break-all">{change.operation === "replace" ? `New values ${change.values.join(", ")} (TTL ${change.ttl}s)` : "The entire record set will be removed."}</span>
      </Stack>, confirmLabel: "Apply DNS change", destructive: true }))) return;
    try {
      await api.confirmDnsChange(zoneId, preview.confirmationId);
      await queries.invalidateQueries({ queryKey: ["dns-records", zoneId] });
      notify.success("DNS change applied.");
    } finally { await queries.invalidateQueries({ queryKey: ["dns-approvals"] }); }
  };
}

export function DnsApprovals() {
  const approve = useApproveDnsChange();
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["dns-approvals"], queryFn: api.listDnsApprovals, refetchInterval: 10_000 });
  if (!query.data?.approvals.length) return null;
  return <section className="card mb-0!">
    <div className="card-title">DNS requests awaiting approval</div>
    <Stack gap={3}>
      {query.data.approvals.map((request) => <div className="flex flex-wrap items-center justify-between gap-2" key={request.confirmationId}>
        <div>
          <strong>{request.domain} · {request.change.name} {request.change.type}</strong>
          <Hint>Requested by {request.requestedBy}. Expires {new Date(request.expiresAt).toLocaleTimeString()}.</Hint>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
          setBusy(true);
          void approve(request.zoneId, request).catch((error) => notify.error(error, "DNS change")).finally(() => setBusy(false));
        }}>Review change</Button>
      </div>)}
    </Stack>
  </section>;
}
