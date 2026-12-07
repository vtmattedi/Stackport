import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, Globe, Loader, Star, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { HostingerSettings } from "../../api/domainManagement";
import type { HostnameOverview, ManagedDomain } from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { StackportAddress } from "../system/StackportAddress";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HostingerPanel } from "./HostingerPanel";
import { DomainAvailability } from "./DomainAvailability";
import { DnsManagement } from "./DnsManagement";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs";

function daysLeft(expiresAt: string | null): string {
  if (!expiresAt) return "";
  const days = Math.ceil((Date.parse(expiresAt) - Date.now()) / 86_400_000);
  return days >= 0 ? `${days} day${days === 1 ? "" : "s"}` : `expired ${-days} day${days === -1 ? "" : "s"} ago`;
}

/** Domain management routes share provider status and keep their current tab in the URL. */
export default function DomainsSection() {
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get("domainTab");
  const tab = requestedTab === "dns" || requestedTab === "hostinger" ? requestedTab : "domains";
  const queries = useQueryClient();
  const hostingerKey = ["hostinger-settings"];
  const hostinger = useQuery({ queryKey: hostingerKey, queryFn: api.getHostinger, refetchInterval: 60_000 });

  async function storeHostingerSettings(settings: HostingerSettings) {
    await queries.cancelQueries({ queryKey: hostingerKey });
    queries.setQueryData<HostingerSettings>(hostingerKey, (current) =>
      current && current.revision > settings.revision ? current : settings);
  }

  function setTab(value: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value === "domains") next.delete("domainTab");
      else next.set("domainTab", value);
      return next;
    }, { replace: true });
  }

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Domain management" className="grid! h-auto! w-full! grid-cols-3 gap-1 sm:w-fit!">
        <TabsTrigger className="min-h-8" value="domains">Domains</TabsTrigger>
        <TabsTrigger className="min-h-8" value="dns">DNS</TabsTrigger>
        <TabsTrigger className="min-h-8" value="hostinger">Hostinger</TabsTrigger>
      </TabsList>
      <TabsContent value="domains">
        <ManagedDomainsView showDns={() => setTab("dns")} hostingerEnabled={hostinger.data?.enabled ?? false} />
      </TabsContent>
      {tab !== "domains" && hostinger.error && <Alert variant="destructive"><AlertDescription>{hostinger.error.message}</AlertDescription></Alert>}
      <TabsContent value="dns">
        {hostinger.data ? <DnsManagement providerEnabled={hostinger.data.enabled} showProvider={() => setTab("hostinger")} showDomains={() => setTab("domains")} />
          : !hostinger.error && <Hint>Loading DNS settings…</Hint>}
      </TabsContent>
      <TabsContent value="hostinger">
        {hostinger.data ? <HostingerPanel settings={hostinger.data} reload={hostinger.refetch} onSaved={storeHostingerSettings} />
          : !hostinger.error && <Hint>Loading Hostinger settings…</Hint>}
      </TabsContent>
    </Tabs>
  );
}

function ManagedDomainsView({ showDns, hostingerEnabled }: { showDns: () => void; hostingerEnabled: boolean }) {
  const [domains, setDomains] = useState<ManagedDomain[] | null>(null);
  const [hostnames, setHostnames] = useState<HostnameOverview[]>([]);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const queries = useQueryClient();

  const load = useCallback(async () => {
    try {
      const [d, h] = await Promise.all([api.getManagedDomains(), api.getHostnames()]);
      setDomains(d.domains);
      setHostnames(h.hostnames);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load the domains");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    try { await work(); await Promise.all([load(), queries.invalidateQueries({ queryKey: ["dns-zones"] })]); }
    catch (err) { notify.error(err, "Domains"); }
    finally { setBusy(""); }
  }

  return (
    <Stack gap={4}>
      <StackportAddress />
      {hostingerEnabled && <DomainAvailability />}
      {error ? <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error}</AlertDescription></Alert> : !domains
        ? <Hint>Loading domains…</Hint> : <>
          <div className="card mb-0!">
            <div className="card-title"><Globe size={13} />Base domains</div>
            <Stack gap={4}>
              <Stack gap={2}>
                <Prose>
                  Add the domains you point at this server. A new project can only be routed to one of them (<code className="mono">example.com</code>, with
                  <code className="mono"> www</code> redirecting one way or the other) or to a subdomain of one (<code className="mono">shop.example.com</code>).
                </Prose>
                <Hint>The default supplies the base domain for new project hostnames. <Button variant="link" className="h-auto p-0 text-xs" onClick={showDns}>Manage DNS</Button></Hint>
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
                    <thead><tr><th>Domain</th><th>Hostnames</th><th /></tr></thead>
                    <tbody>
                      {domains.map((domain) => (
                        <tr key={domain.id}>
                          <td className="mono">{domain.name} {domain.isDefault && <span className="muted-text">(default)</span>}</td>
                          <td>{domain.hostnameCount}</td>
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
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Stack>
          </div>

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
      </>}
    </Stack>
  );
}
