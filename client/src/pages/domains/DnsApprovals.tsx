import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { DnsPreview } from "../../api/domainManagement";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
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
      const { outcome } = await api.confirmDnsChange(zoneId, preview.confirmationId);
      await queries.invalidateQueries({ queryKey: ["dns-records", zoneId] });
      if (outcome === "applied") notify.success("DNS change verified.");
      else throw new Error(outcome === "conflict"
        ? "The provider returned a different record set. Review the current records before making another change."
        : "The provider did not confirm the requested state. Check the current records before trying again.");
    } finally { await queries.invalidateQueries({ queryKey: ["dns-approvals"] }); }
  };
}

export function DnsApprovals() {
  const approve = useApproveDnsChange();
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["dns-approvals"], queryFn: api.listDnsApprovals, refetchInterval: 10_000 });
  return <section className="card mb-0!">
    <div className="card-title">DNS approvals {query.data && <span className="font-normal">({query.data.approvals.length})</span>}</div>
    <Stack gap={3}>
      {query.isPending && <Hint>Checking for pending requests…</Hint>}
      {query.error && <Alert variant="destructive"><AlertDescription>{query.error.message}</AlertDescription></Alert>}
      {query.data?.approvals.length === 0 && <Hint>No DNS requests awaiting approval.</Hint>}
      {query.data?.approvals.map((request) => <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border pt-3" key={request.confirmationId}>
        <div className="min-w-0 wrap-anywhere">
          <strong>{request.domain} · {request.change.name} {request.change.type}</strong>
          <Hint>Requested by {request.requestedBy}. Expires {new Date(request.expiresAt).toLocaleTimeString()}.</Hint>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
            setBusy(true);
            void approve(request.zoneId, request).catch((error) => notify.error(error, "DNS change")).finally(() => setBusy(false));
          }}>Review change</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => {
            setBusy(true);
            void api.rejectDnsChange(request.zoneId, request.confirmationId).then(() => notify.success("DNS request rejected."))
              .catch((error) => notify.error(error, "DNS request")).finally(async () => { await query.refetch(); setBusy(false); });
          }}>Reject</Button>
        </div>
      </div>)}
    </Stack>
  </section>;
}
