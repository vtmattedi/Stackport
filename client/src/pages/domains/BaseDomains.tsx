import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, ListTree, Loader, Plus, ShieldCheck, Star, Trash2, Waypoints } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { DnsZone, VerificationResult } from "../../api/domainManagement";
import type { ManagedDomain } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { Panel } from "../../components/ui/panel";
import { useHostingerSettings } from "../../hooks/useHostingerSettings";
import { notify } from "../../lib/notify";
import styles from "../project/Ingress.module.scss";
import { DnsApprovals } from "./DnsApprovals";
import { DnsRecordsPanel } from "./DnsRecordsPanel";
import { AvailabilityForm } from "./DomainAvailability";

const DOMAINS = ["managed-domains"];
const ZONES = ["dns-zones"];

/** Domains > Domains and DNS: the domains hostnames are made from, and their DNS records where a provider lets Stackport edit them. */
export function BaseDomains() {
  const queries = useQueryClient();
  const confirm = useConfirm();
  const hostinger = useHostingerSettings();
  const provider = hostinger.data?.enabled === true && hostinger.data.hasToken;
  const domains = useQuery({ queryKey: DOMAINS, queryFn: api.getManagedDomains });
  const zones = useQuery({ queryKey: ZONES, queryFn: api.listDnsZones, enabled: provider });
  const [adding, setAdding] = useState(false);
  const [records, setRecords] = useState<DnsZone | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<ReadonlyMap<string, VerificationResult>>(new Map());

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      await Promise.all([queries.invalidateQueries({ queryKey: DOMAINS }), queries.invalidateQueries({ queryKey: ZONES })]);
    } catch (error) {
      notify.error(error, "The domain could not be changed");
    } finally {
      setBusy(false);
    }
  }

  const setDns = (zone: DnsZone, enabled: boolean) => run(async () => {
    const data = await api.setDnsZone(zone.id, enabled);
    // A read started before the write may still contain the previous state.
    await queries.cancelQueries({ queryKey: ZONES });
    queries.setQueryData(ZONES, data);
    if (!enabled) await queries.invalidateQueries({ queryKey: ["dns-approvals"] });
  });

  const check = (domain: ManagedDomain, zone: DnsZone) => run(async () => {
    const result = await api.verifyHostingerDomain(zone.id);
    setChecked((current) => new Map(current).set(domain.name, result));
  });

  const remove = (domain: ManagedDomain) => run(async () => {
    if (!(await confirm({ title: `Remove ${domain.name}?`, description: "New hostnames can no longer be made from it. Its DNS records stay as they are.", confirmLabel: "Remove domain", destructive: true }))) return;
    await api.removeManagedDomain(domain.id);
    notify.success(`${domain.name} removed.`);
  });

  function row(domain: ManagedDomain) {
    const zone = zones.data?.zones.find(({ name }) => name === domain.name);
    const result = checked.get(domain.name);
    return (
      <li key={domain.id} className={styles.row}>
        <span className={styles.name}><span className="mono">{domain.name}</span>{domain.isDefault && <small>Suggested for new projects</small>}</span>
        <span className={styles.fact}>{domain.hostnameCount === 0 ? <span data-tone="idle">No hostname uses it</span>
          : <Link className="ext-link" to={`/domains/hostnames?q=${encodeURIComponent(domain.name)}`}>{domain.hostnameCount} hostname{domain.hostnameCount === 1 ? "" : "s"}</Link>}</span>
        <span className={styles.fact}>{!provider || !zone ? <span data-tone="idle">DNS edited elsewhere</span>
          : zone.enabled ? <Button type="button" variant="outline" size="sm" onClick={() => setRecords(zone)}><ListTree size={14} />DNS records</Button>
          : <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void setDns(zone, true)}>Manage its DNS here</Button>}</span>
        <span className={styles.menu}>
          <Menu label={`Actions for ${domain.name}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Actions for ${domain.name}`}><Ellipsis size={16} /></Button>}>
            {!domain.isDefault && <MenuItem onSelect={() => void run(async () => { await api.setDefaultManagedDomain(domain.id); })}><Star />Suggest for new projects</MenuItem>}
            {provider && zone && <><MenuItem onSelect={() => void check(domain, zone)}><ShieldCheck />Check access at Hostinger</MenuItem>
              {zone.enabled && <MenuItem onSelect={() => void setDns(zone, false)}><Waypoints />Stop managing its DNS</MenuItem>}</>}
            <MenuSeparator />
            <MenuItem danger disabled={domain.hostnameCount > 0} onSelect={() => void remove(domain)}><Trash2 />{domain.hostnameCount > 0 ? "In use, cannot be removed" : "Remove"}</MenuItem>
          </Menu>
        </span>
        {result && <div className={styles.output} data-ok={result.is_accessible || undefined} role="status">
          {result.is_accessible ? "Hostinger confirmed access to this domain." : "Hostinger has not confirmed access."}
          {!result.is_accessible && result.txt_to_verify && <> Add a TXT record with <code className="break-all">{result.txt_to_verify}</code>, then check again.</>}
        </div>}
      </li>
    );
  }

  const list = domains.data?.domains ?? [];
  return (
    <>
      {provider && <DnsApprovals />}
      <section className={styles.card} aria-labelledby="base-domains-heading">
        <header>
          <div><h2 id="base-domains-heading">Your domains</h2><p>Hostnames are made from these, such as shop.example.com from example.com.</p></div>
          <span className={styles.tools}><Button type="button" onClick={() => setAdding(true)}><Plus size={14} />Add domain</Button></span>
        </header>
        {domains.error && !domains.data ? <p className={styles.empty} role="alert">{domains.error.message}</p>
          : domains.isPending ? <p className={styles.empty}>Loading domains…</p>
          : list.length === 0 ? <p className={styles.empty}>None yet. Add a domain you own to give projects an address on it.</p>
          : <ul>{list.map(row)}</ul>}
        {zones.error && <p className={styles.notice} role="alert">DNS could not be read: {zones.error.message}</p>}
      </section>
      {hostinger.data && !provider && <p className="text-sm text-[var(--dim)]">
        Domains at Hostinger can have their DNS records edited here, with every change reviewed first. <Link className="ext-link" to="/settings/credentials#hostinger">{hostinger.data.enabled ? "Choose an API token" : "Connect Hostinger"}</Link>
      </p>}
      {adding && <AddDomainPanel provider={provider} onClose={() => setAdding(false)} onAdded={() => {
        void queries.invalidateQueries({ queryKey: DOMAINS });
        void queries.invalidateQueries({ queryKey: ZONES });
      }} />}
      <Panel open={!!records} onOpenChange={(open) => { if (!open) setRecords(null); }} size="wide" title={records ? `DNS records of ${records.name}` : ""} description="You review every change before it is sent to the provider.">
        {records && <DnsRecordsPanel zone={records} />}
      </Panel>
    </>
  );
}

function AddDomainPanel({ provider, onClose, onAdded }: { provider: boolean; onClose: () => void; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.addManagedDomain(name.trim());
      notify.success(`${name.trim()} added.`);
      onAdded();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The domain could not be added.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Add a domain"
      footer={<><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="add-domain-form" disabled={busy || !name.trim()}>{busy && <Loader size={14} className="spin" />}Add domain</Button></>}>
      <div className="grid gap-6">
        <form id="add-domain-form" onSubmit={(event) => void add(event)}>
          <Field label="Domain you own" htmlFor="base-domain" hint="Its DNS has to point at this server, for example with a wildcard record." error={error || undefined}>
            <Input id="base-domain" value={name} onChange={(event) => setName(event.target.value)} placeholder="example.com" autoCapitalize="none" spellCheck={false} required />
          </Field>
        </form>
        {provider && <details>
          <summary className="cursor-pointer text-sm text-[var(--link)]">Look for a domain to register</summary>
          <div className="mt-4"><AvailabilityForm initialDomain={name} /></div>
        </details>}
      </div>
    </Panel>
  );
}
