import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { AlertCircle, Globe, Loader, Star, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { HostnameOverview, ManagedDomain } from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { useQueryClient } from "@tanstack/react-query";
import { useHostingerSettings } from "../../hooks/useHostingerSettings";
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
  const tab = requestedTab === "dns" ? "dns" : "domains";
  const hostinger = useHostingerSettings();
  const providerEnabled = hostinger.data?.enabled === true && hostinger.data.hasToken;

  if (requestedTab === "hostinger") {
    const search = new URLSearchParams(params);
    search.delete("domainTab");
    return <Navigate to={{ pathname: "/settings/hostinger", search: search.toString() }} replace />;
  }

  function setTab(value: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value === "domains") next.delete("domainTab");
      else next.set("domainTab", value);
      return next;
    });
  }

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Domain management" className="grid! h-auto! w-full! grid-cols-2 gap-1 sm:w-fit!">
        <TabsTrigger className="min-h-11 sm:min-h-8" value="domains">Domains</TabsTrigger>
        <TabsTrigger className="min-h-11 sm:min-h-8" value="dns">DNS</TabsTrigger>
      </TabsList>
      <TabsContent value="domains">
        <ManagedDomainsView providerEnabled={providerEnabled} missingToken={hostinger.data?.enabled === true && !hostinger.data.hasToken} />
      </TabsContent>
      {tab !== "domains" && hostinger.error && <Alert variant="destructive"><AlertDescription>{hostinger.error.message}</AlertDescription></Alert>}
      <TabsContent value="dns">
        {hostinger.data ? <DnsManagement providerEnabled={providerEnabled} showDomains={() => setTab("domains")} />
          : !hostinger.error && <Hint>Loading DNS settings…</Hint>}
      </TabsContent>
    </Tabs>
  );
}

function ManagedDomainsView({ providerEnabled, missingToken }: { providerEnabled: boolean; missingToken: boolean }) {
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
      {error ? <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error}</AlertDescription></Alert> : !domains
        ? <Hint>Loading domains…</Hint> : <>
          <div className="card mb-0!">
            <div className="card-title"><Globe size={13} />Base domains</div>
            <Stack gap={4}>
              <Prose>Add a domain you own to use it for project hostnames. The default is suggested for new projects.</Prose>
              <form className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => { event.preventDefault(); void run("add", async () => { await api.addManagedDomain(name.trim()); setName(""); notify.success("Base domain added."); }); }}>
                <Field htmlFor="base-domain" label="Base domain" className="w-full max-w-xs">
                  <Input id="base-domain" className="max-md:min-h-11" value={name} onChange={(event) => setName(event.target.value)} placeholder="example.com" required />
                </Field>
                <div className="form-actions">
                  <Button type="submit" disabled={busy !== "" || !name.trim()}>{busy === "add" ? <Loader size={14} className="spin" /> : null} Add domain</Button>
                  {providerEnabled && <DomainAvailability initialDomain={name} />}
                </div>
              </form>
              {missingToken && <Hint>Select a saved API token in <Link className="ext-link" to="/settings/hostinger">Hostinger settings</Link> to check availability and manage DNS.</Hint>}
              <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm" aria-label="Related domain settings">
                <a className="ext-link" href="#project-hostnames">Project hostnames</a>
                <Link className="ext-link" to="?domainTab=dns">DNS approvals</Link>
                <Link className="ext-link" to="/settings/access">Console address</Link>
              </nav>
              {domains.length === 0 ? (
                <Hint>No managed domains yet. A new project cannot be routed until one is added.</Hint>
              ) : (
                <div className="table-wrap">
                  <table role="table" className="record-table">
                    <thead><tr><th>Domain</th><th>Hostnames</th><th /></tr></thead>
                    <tbody>
                      {domains.map((domain) => (
                        <tr key={domain.id}>
                          <td className="mono">{domain.name} {domain.isDefault && <span className="muted-text">(default)</span>}</td>
                          <td data-label="Hostnames">{domain.hostnameCount}</td>
                          <td>
                            <div className="flex flex-wrap gap-1.5">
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

          <section id="project-hostnames" tabIndex={-1} className="card mb-0!" aria-label="Project hostnames">
            <div className="card-title">Project hostnames</div>
            {hostnames.length === 0 ? (
              <Hint>No project has a hostname yet.</Hint>
            ) : (
              <div className="table-wrap">
                <table role="table" className="record-table">
                  <thead><tr><th>Hostname</th><th>Project</th><th>Route</th><th>SSL</th><th>Certificate</th></tr></thead>
                  <tbody>
                    {hostnames.map((host) => (
                      <tr key={host.id}>
                        <td className="mono">
                          {host.domain}
                          {host.alsoAnswers && <div className="muted-text">{host.alsoAnswers} redirects here</div>}
                          {!host.baseDomain && <div className="muted-text">not on a managed domain</div>}
                        </td>
                        <td data-label="Project"><Link className="ext-link" to={`/instances/${host.instanceId}/domains`}
                          aria-label={`Manage ${host.domain} for ${host.projectName}`}>{host.projectName}</Link></td>
                        <td data-label="Route" className="mono">{host.service ? `${host.service}:${host.containerPort}` : <span className="muted-text">pick a service</span>}</td>
                        <td data-label="SSL">{host.useSsl ? "on" : "off"}</td>
                        <td data-label="Certificate">{host.certificate ? `${host.certificate.status}${host.certificate.expiresAt ? `, ${daysLeft(host.certificate.expiresAt)}` : ""}` : "none"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
      </>}
    </Stack>
  );
}
