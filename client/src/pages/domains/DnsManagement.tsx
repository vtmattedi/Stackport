import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { DnsZone, VerificationResult } from "../../api/domainManagement";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { DnsApprovals } from "./DnsApprovals";
import { DnsRecordsPanel } from "./DnsRecordsPanel";

const zoneQueryKey = ["dns-zones"] as const;

export function DnsManagement({ providerEnabled, showDomains }: {
  providerEnabled: boolean;
  showDomains: () => void;
}) {
  const queries = useQueryClient();
  const zones = useQuery({ queryKey: zoneQueryKey, queryFn: api.listDnsZones, enabled: providerEnabled });
  const [busy, setBusy] = useState<number | null>(null);
  const [selectedZone, setSelectedZone] = useState<number | null>(null);
  const [verification, setVerification] = useState<{ id: number; result: VerificationResult } | null>(null);

  async function run(zone: DnsZone, work: () => Promise<void>) {
    setBusy(zone.id);
    try { await work(); }
    catch (error) { notify.error(error, "DNS management"); }
    finally { setBusy(null); }
  }

  return <Stack gap={4}>
    {providerEnabled && <DnsApprovals />}
    <section className="card mb-0!">
      <div className="card-title">DNS management</div>
      <Stack gap={3}>
        {!providerEnabled ? <>
          <Hint>Enable the Hostinger integration to verify domains, manage records and review DNS changes requested by API or MCP tokens.</Hint>
          <div><Button asChild variant="outline"><Link to="/settings/credentials#hostinger">Set up Hostinger</Link></Button></div>
        </> : <>
          <Hint>Enable DNS management per domain. Stackport requires an administrator to review each record change.</Hint>
          {zones.error && <Alert variant="destructive"><AlertDescription>{zones.error.message}</AlertDescription></Alert>}
          {zones.isPending && <Hint>Loading DNS zones…</Hint>}
          {zones.data?.zones.length === 0 && <>
            <Hint>Add a base domain before managing its DNS.</Hint>
            <div><Button type="button" variant="outline" onClick={showDomains}>Open base domains</Button></div>
          </>}
          {zones.data?.zones.map((zone) => {
            const expanded = selectedZone === zone.id && zone.enabled;
            const result = verification?.id === zone.id ? verification.result : null;
            return <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3" key={zone.id}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <strong className="text-sm wrap-anywhere">{zone.name}</strong>
                  <Badge variant={zone.enabled ? "secondary" : "outline"}>{zone.enabled ? "DNS enabled" : "DNS disabled"}</Badge>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void run(zone, async () => {
                    const data = await api.setDnsZone(zone.id, !zone.enabled);
                    // A read started before the write may still contain the previous state.
                    await queries.cancelQueries({ queryKey: zoneQueryKey });
                    queries.setQueryData(zoneQueryKey, data);
                    if (zone.enabled) {
                      if (selectedZone === zone.id) setSelectedZone(null);
                      await queries.invalidateQueries({ queryKey: ["dns-approvals"] });
                    }
                    await queries.invalidateQueries({ queryKey: zoneQueryKey });
                  })}>{zone.enabled ? "Disable DNS" : "Enable DNS"}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void run(zone, async () => {
                    setVerification(null);
                    setVerification({ id: zone.id, result: await api.verifyHostingerDomain(zone.id) });
                  })}>Verify</Button>
                  {zone.enabled && <Button type="button" variant={expanded ? "secondary" : "outline"} size="sm" aria-expanded={expanded}
                    onClick={() => setSelectedZone(expanded ? null : zone.id)}>{expanded ? "Hide records" : "Records"}</Button>}
                </div>
              </div>
              {result && <Alert><AlertDescription>
                {result.is_accessible ? "Hostinger confirmed access." : "Hostinger has not verified access."}
                {!result.is_accessible && result.txt_to_verify && <div className="break-all">Add the TXT verification value <code>{result.txt_to_verify}</code>, then check again.</div>}
              </AlertDescription></Alert>}
              {expanded && <DnsRecordsPanel zone={zone} />}
            </div>;
          })}
        </>}
      </Stack>
    </section>
  </Stack>;
}
