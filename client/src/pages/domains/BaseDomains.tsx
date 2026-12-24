import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Globe, Loader, Star, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { ManagedDomain } from "../../api/types";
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

/** Domains > Base domains: the domains new hostnames can use. */
export function BaseDomains() {
  const hostinger = useHostingerSettings();
  const providerEnabled = hostinger.data?.enabled === true && hostinger.data.hasToken;
  const missingToken = hostinger.data?.enabled === true && !hostinger.data.hasToken;
  const [domains, setDomains] = useState<ManagedDomain[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const queries = useQueryClient();

  const load = useCallback(async () => {
    try {
      setDomains((await api.getManagedDomains()).domains);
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
              {missingToken && <Hint>Select a saved API token in <Link className="ext-link" to="/settings/credentials#hostinger">Hostinger settings</Link> to check availability and manage DNS.</Hint>}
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

      </>}
    </Stack>
  );
}
