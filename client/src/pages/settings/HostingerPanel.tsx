import { useState } from "react";
import { api } from "../../api/client";
import { Button } from "../../components/ui/button";
import { Field, CheckRow } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint } from "../../components/ui/text";
import type { DomainSearchResult, HostingerSettings } from "../../api/domainManagement";
import { notify } from "../../lib/notify";

export function HostingerPanel({ settings, reload }: { settings: HostingerSettings; reload: () => Promise<unknown> }) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [token, setToken] = useState("");
  const [vps, setVps] = useState(String(settings.vpsId ?? ""));
  const [busy, setBusy] = useState(false);
  const [domain, setDomain] = useState("");
  const [tlds, setTlds] = useState("com, net, org");
  const [results, setResults] = useState<DomainSearchResult[] | null>(null);
  const usage = settings.usage;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try { await work(); }
    catch (error) { notify.error(error, "Hostinger"); }
    finally { setBusy(false); }
  }

  return <Stack gap={4}>
    <section className="card mb-0!">
      <div className="card-title">Hostinger</div>
      <form onSubmit={(event) => {
        event.preventDefault();
        void run(async () => { await api.saveHostinger({ enabled, token: token.trim() || undefined, vpsId: vps ? Number(vps) : null }); setToken(""); await reload(); });
      }}>
        <Stack gap={3}>
          <CheckRow control={<Switch checked={enabled} onCheckedChange={setEnabled} />} title="Enable Hostinger integration" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="API token" htmlFor="hostinger-token" hint={settings.hasToken ? "Leave blank to keep the stored token." : undefined}>
              <Input id="hostinger-token" type="password" autoComplete="new-password" value={token} onChange={(event) => setToken(event.target.value)} />
            </Field>
            <Field label="VPS ID" htmlFor="hostinger-vps" hint="Optional. Enables monthly traffic monitoring.">
              <Input id="hostinger-vps" type="number" min={1} value={vps} onChange={(event) => setVps(event.target.value)} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || (enabled && !settings.hasToken && !token.trim())}>Save integration</Button>
            {settings.enabled && settings.vpsId && <Button variant="outline" type="button" disabled={busy} onClick={() => void run(async () => { await api.refreshHostinger(); await reload(); })}>Refresh traffic</Button>}
          </div>
        </Stack>
      </form>
      {settings.enabled && settings.vpsId && <Stack gap={2} className="mt-4">
        <Hint>{usage?.coverage ? `${usage.hostname} · ${usage.period} UTC · ${((usage.incomingBytes + usage.outgoingBytes) * 100 / usage.allowanceBytes).toFixed(1)}% estimated usage · ${settings.usageError ? "last complete check" : "checked"} ${new Date(usage.observedAt).toLocaleString()}` : `Traffic estimate unavailable for ${settings.currentPeriod} UTC. Waiting for samples covering the month to date.`}</Hint>
        {usage?.coverage && <Hint>{((usage.incomingBytes + usage.outgoingBytes) / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })} GB transferred of {(usage.allowanceBytes / 1e9).toLocaleString()} GB · samples {new Date(usage.coverage.from).toLocaleString()} to {new Date(usage.coverage.through).toLocaleString()} · alerts at 50%, 75% and 90%</Hint>}
        {settings.usageError && <Hint>{settings.usageError}</Hint>}
      </Stack>}
    </section>
    {settings.enabled && <section className="card mb-0!">
      <div className="card-title">Domain availability</div>
      <form onSubmit={(event) => {
        event.preventDefault();
        setResults(null);
        void run(async () => setResults((await api.searchHostingerDomains(domain.trim(), tlds.split(",").map((value) => value.trim()).filter(Boolean))).results));
      }}>
        <Stack gap={3}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Domain name" htmlFor="hostinger-search-name"><Input id="hostinger-search-name" required placeholder="example" value={domain} onChange={(event) => setDomain(event.target.value)} /></Field>
            <Field label="Extensions" htmlFor="hostinger-search-tlds"><Input id="hostinger-search-tlds" required value={tlds} onChange={(event) => setTlds(event.target.value)} /></Field>
          </div>
          <div><Button type="submit" variant="outline" disabled={busy}>Check availability</Button></div>
        </Stack>
      </form>
      {results && <Stack gap={2} className="mt-3">
        {results.length ? results.map((result, index) => <Hint key={`${result.domain}-${index}`}><strong>{result.domain ?? "Unknown domain"}</strong> · {result.is_available ? "Available" : "Unavailable"}{result.is_premium && " · Premium"}{result.restriction && ` · ${result.restriction}`}</Hint>) : <Hint>No results returned.</Hint>}
      </Stack>}
    </section>}
  </Stack>;
}
