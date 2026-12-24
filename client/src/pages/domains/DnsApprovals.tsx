import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { DnsPreview } from "../../api/domainManagement";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { notify } from "../../lib/notify";
import styles from "../project/Ingress.module.scss";

export function useApproveDnsChange() {
  const confirm = useConfirm();
  const queries = useQueryClient();
  /** Resolves to whether the change was applied. */
  return async (zoneId: number, preview: DnsPreview): Promise<boolean> => {
    const { change, previous } = preview;
    const record = `${change.name} ${change.type}`;
    if (!(await confirm({ title: `${change.operation === "delete" ? "Delete" : "Replace"} ${record} on ${preview.domain}?`,
      description: preview.warning, body: <Stack gap={2}>
        <span className="break-all">Current values {previous ? `${previous.values.join(", ")} (TTL ${previous.ttl}s)` : "none"}</span>
        <span className="break-all">{change.operation === "replace" ? `New values ${change.values.join(", ")} (TTL ${change.ttl}s)` : "The entire record set will be removed."}</span>
      </Stack>, confirmLabel: "Apply DNS change", destructive: true }))) return false;
    try {
      const { outcome } = await api.confirmDnsChange(zoneId, preview.confirmationId);
      await queries.invalidateQueries({ queryKey: ["dns-records", zoneId] });
      if (outcome === "applied") {
        notify.success("DNS change applied.");
        return true;
      }
      throw new Error(outcome === "conflict"
        ? "The provider returned a different record set. Review the current records before making another change."
        : "The provider did not confirm the requested state. Check the current records before trying again.");
    } finally { await queries.invalidateQueries({ queryKey: ["dns-approvals"] }); }
  };
}

/** Changes a client asked for that wait for a person. Nothing is shown while there are none. */
export function DnsApprovals() {
  const approve = useApproveDnsChange();
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["dns-approvals"], queryFn: api.listDnsApprovals, refetchInterval: 10_000 });
  const requests = query.data?.approvals ?? [];

  async function run(work: () => Promise<unknown>, title: string) {
    setBusy(true);
    try { await work(); }
    catch (error) { notify.error(error, title); }
    finally { await query.refetch(); setBusy(false); }
  }

  if (query.error && !query.data) return <Alert variant="destructive"><AlertDescription>DNS requests could not be read: {query.error.message}</AlertDescription></Alert>;
  if (!requests.length) return null;
  return (
    <section className={styles.card} aria-labelledby="dns-approvals-heading">
      <header><div><h2 id="dns-approvals-heading">Waiting for you</h2><p>DNS changes an API or MCP client asked for.</p></div></header>
      <ul>{requests.map((request) => (
        <li key={request.confirmationId} className={styles.row}>
          <span className={styles.name}><span className="mono">{request.change.name} {request.change.type}</span><small>on {request.domain}</small></span>
          <span className={styles.fact}>{request.change.operation === "delete" ? "Delete the record" : <span className="mono break-all">{request.change.values.join(", ")}</span>}</span>
          <span className={styles.fact}>Asked by {request.requestedBy}<small>Until {new Date(request.expiresAt).toLocaleTimeString()}</small></span>
          <span className="flex gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void run(() => approve(request.zoneId, request), "The DNS change was not applied")}>Review</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.rejectDnsChange(request.zoneId, request.confirmationId), "The request could not be rejected")}>Reject</Button>
          </span>
        </li>
      ))}</ul>
    </section>
  );
}
