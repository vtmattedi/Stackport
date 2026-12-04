import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Globe, Loader, Star, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { HostnameOverview, ManagedDomain } from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { StackportAddress } from "../system/StackportAddress";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { useQuery } from "@tanstack/react-query";
import { HostingerPanel } from "./HostingerPanel";
import { DnsRecordsPanel } from "./DnsRecordsPanel";
import { DnsApprovals } from "./DnsApprovals";
import type { VerificationResult } from "../../api/domainManagement";

function daysLeft(expiresAt: string | null): string {
  if (!expiresAt) return "";
  const days = Math.ceil((Date.parse(expiresAt) - Date.now()) / 86_400_000);
  return days >= 0 ? `${days} day${days === 1 ? "" : "s"}` : `expired ${-days} day${days === -1 ? "" : "s"} ago`;
}

/** The base domains Stackport manages, and every hostname on them. A project's hostname is a label on one of these (or the
 *  bare domain, with www either way); adding a base domain here is what makes the label picker appear on a project. */
export default function DomainsSection() {
  const [domains, setDomains] = useState<ManagedDomain[] | null>(null);
  const [hostnames, setHostnames] = useState<HostnameOverview[]>([]);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const [selectedZone, setSelectedZone] = useState<number | null>(null);
  const [verification, setVerification] = useState<VerificationResult | null>(null);
  const hostinger = useQuery({ queryKey: ["hostinger-settings"], queryFn: api.getHostinger, refetchInterval: 60_000 });
  const zones = useQuery({ queryKey: ["dns-zones"], queryFn: api.listDnsZones });
  const activeZone = zones.data?.zones.find((zone) => zone.id === selectedZone && zone.enabled);

  const load = useCallback(async () => {
    try {
      const [d, h] = await Promise.all([api.getManagedDomains(), api.getHostnames()]);
      setDomains(d.domains);
      setHostnames(h.hostnames);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load the domains");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    try { await work(); await Promise.all([load(), zones.refetch()]); }
    catch (err) { notify.error(err, "Domains"); }
    finally { setBusy(""); }
  }

  if (error) return <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error}</AlertDescription></Alert>;
  if (!domains) return <Loader size={14} className="spin" />;

  return (
    <Stack gap={4}>
      <StackportAddress />

      <div className="card mb-0!">
        <div className="card-title"><Globe size={13} />Base domains</div>
        <Stack gap={4}>
          <Stack gap={2}>
            <Prose>
              Add the domains you point at this server. A new project can only be routed to one of them (<code className="mono">example.com</code>, with
              <code className="mono"> www</code> redirecting one way or the other) or to a subdomain of one (<code className="mono">shop.example.com</code>).
            </Prose>
            <Hint>The default supplies the base domain for new project hostnames. Enable DNS management on a domain to manage its records here.</Hint>
          </Stack>
          <form
            className="flex max-w-xl gap-2"
            onSubmit={(event) => { event.preventDefault(); void run("add", async () => { await api.addManagedDomain(name.trim()); setName(""); notify.success("Domain added."); }); }}
          >
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="example.com" aria-label="Base domain" />
            <Button type="submit" disabled={busy !== "" || !name.trim()}>{busy === "add" ? <Loader size={14} className="spin" /> : null} Add domain</Button>
          </form>
          {domains.length === 0 ? (
            <Hint>No managed domains yet. A new project cannot be routed until one is added.</Hint>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Domain</th><th>Hostnames</th>{hostinger.data?.enabled && <th>Hostinger DNS</th>}<th /></tr></thead>
                <tbody>
                  {domains.map((domain) => {
                    const zone = zones.data?.zones.find((zone) => zone.id === domain.id);
                    return (
                    <tr key={domain.id}>
                      <td className="mono">{domain.name} {domain.isDefault && <span className="muted-text">(default)</span>}</td>
                      <td>{domain.hostnameCount}</td>
                      {hostinger.data?.enabled && <td>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" variant="outline" disabled={!!busy || !zone} onClick={() => void run(`dns-${domain.id}`, async () => { await api.setDnsZone(domain.id, !zone?.enabled); })}>{zone?.enabled ? "Disable DNS" : "Enable DNS"}</Button>
                          {zone?.enabled && <Button size="sm" type="button" variant="outline" onClick={() => setSelectedZone(zone.id)}>Records</Button>}
                          <Button size="sm" type="button" variant="ghost" disabled={!!busy} onClick={() => void run(`verify-${domain.id}`, async () => { setVerification(null); setVerification(await api.verifyHostingerDomain(domain.id)); })}>Verify</Button>
                        </div>
                      </td>}
                      <td>
                        <div className="flex justify-end gap-1.5">
                          {!domain.isDefault && (
                            <Button type="button" size="sm" variant="outline" disabled={busy !== ""}
                              onClick={() => void run(`default-${domain.id}`, async () => { await api.setDefaultManagedDomain(domain.id); })}>
                              <Star size={12} /> Make default
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="outline" disabled={busy !== "" || domain.hostnameCount > 0}
                            title={domain.hostnameCount > 0 ? "Hostnames still use this domain" : undefined}
                            onClick={() => void run(`remove-${domain.id}`, async () => { await api.removeManagedDomain(domain.id); notify.success("Domain removed."); })}>
                            <Trash2 size={12} /> Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {hostinger.data?.enabled && verification && <Alert><AlertDescription>
            {verification.domain} · {verification.is_accessible ? "Hostinger confirmed access." : "Hostinger has not verified access."}
            {!verification.is_accessible && verification.txt_to_verify && <div className="break-all">Add the TXT verification value <code>{verification.txt_to_verify}</code>, then check again.</div>}
          </AlertDescription></Alert>}
        </Stack>
      </div>

      {hostinger.data?.enabled && <DnsApprovals />}
      {hostinger.data?.enabled && activeZone && <DnsRecordsPanel key={activeZone.id} zone={activeZone} />}
      {hostinger.data && <HostingerPanel settings={hostinger.data} reload={hostinger.refetch} />}
      {hostinger.error && <Alert variant="destructive"><AlertDescription>{hostinger.error.message}</AlertDescription></Alert>}

      <div className="card mb-0!">
        <div className="card-title">Hostnames</div>
        {hostnames.length === 0 ? (
          <Hint>No project has a hostname yet.</Hint>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Hostname</th><th>Project</th><th>Route</th><th>SSL</th><th>Certificate</th></tr></thead>
              <tbody>
                {hostnames.map((host) => (
                  <tr key={host.id}>
                    <td className="mono">
                      {host.domain}
                      {host.alsoAnswers && <div className="muted-text">{host.alsoAnswers} redirects here</div>}
                      {!host.baseDomain && <div className="muted-text">not on a managed domain</div>}
                    </td>
                    <td><Link to={`/projects/${host.projectId}/domains`}>{host.projectName}</Link></td>
                    <td className="mono">{host.service ? `${host.service}:${host.containerPort}` : <span className="muted-text">pick a service</span>}</td>
                    <td>{host.useSsl ? "on" : "off"}</td>
                    <td>{host.certificate ? `${host.certificate.status}${host.certificate.expiresAt ? `, ${daysLeft(host.certificate.expiresAt)}` : ""}` : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Stack>
  );
}
