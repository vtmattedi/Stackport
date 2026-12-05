import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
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
  const coverage = usage?.coverage;
  const used = usage ? usage.incomingBytes + usage.outgoingBytes : 0;
  const percentage = usage && coverage ? used * 100 / usage.allowanceBytes : 0;
  const gb = (bytes: number) => (bytes / 1e9).toLocaleString(undefined, { maximumFractionDigits: 2 });

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try { await work(); }
    catch (error) { notify.error(error, "Hostinger"); }
    finally { setBusy(false); }
  }

  return <Stack gap={4}>
    <section className="card mb-0!">
      <div className="card-title">Hostinger integration <Badge variant="outline">{settings.enabled ? "Enabled" : "Disabled"}</Badge></div>
      <form onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await api.saveHostinger({ enabled, token: token.trim() || undefined, vpsId: vps ? Number(vps) : null });
          setToken("");
          await reload();
          notify.success("Hostinger integration saved.");
        });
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
          </div>
        </Stack>
      </form>
    </section>
    <section className="card mb-0!">
      <div className="card-title">Monthly VPS traffic</div>
      <Stack gap={3}>
        {!settings.enabled || !settings.vpsId
          ? <Hint>Enable Hostinger and save a VPS ID to monitor monthly traffic.</Hint>
          : <>
            {usage && coverage ? <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <strong className="text-lg tabular-nums">{percentage.toFixed(1)}% estimated usage</strong>
                <Hint>{gb(used)} GB of {gb(usage.allowanceBytes)} GB · {usage.period} UTC</Hint>
              </div>
              <div role="meter" aria-label="Monthly VPS traffic quota" aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={Math.min(100, percentage)} aria-valuetext={`Estimated usage is ${percentage.toFixed(1)}% of quota`}
                className="relative h-2 overflow-hidden rounded-full bg-muted">
                <div className={percentage >= 90 ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${Math.min(100, percentage)}%` }} />
                {[50, 75, 90].map((threshold) => <span aria-hidden="true" key={threshold} className="absolute top-0 h-full w-px bg-foreground/70" style={{ left: `${threshold}%` }} />)}
              </div>
              <Hint>{usage.hostname} · {settings.usageError ? "Last complete check" : "Checked"} {new Date(usage.observedAt).toLocaleString()}</Hint>
              <Hint>Samples from {new Date(coverage.from).toLocaleString()} to {new Date(coverage.through).toLocaleString()}</Hint>
            </> : <Hint>Waiting for samples covering {settings.currentPeriod} UTC to date.</Hint>}
            {settings.usageError && <Alert variant="destructive"><AlertDescription>{settings.usageError}</AlertDescription></Alert>}
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" type="button" disabled={busy} onClick={() => void run(async () => {
                try { await api.refreshHostinger(); }
                finally { await reload(); }
              })}>Refresh traffic</Button>
              <Hint>Alerts at 50%, 75% and 90%. <Link className="ext-link" to="/settings/notifications">Notification settings</Link></Hint>
            </div>
          </>}
      </Stack>
    </section>
    <section className="card mb-0!">
      <div className="card-title">Domain availability</div>
      {!settings.enabled ? <Hint>Enable Hostinger to search for available domains.</Hint> : <form onSubmit={(event) => {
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
      </form>}
      {settings.enabled && results && <Stack gap={2} className="mt-3" aria-live="polite">
        {results.length ? results.map((result, index) => <div key={`${result.domain}-${index}`} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5">
          <strong className="text-sm wrap-anywhere">{result.domain ?? "Unknown domain"}</strong>
          <Badge variant={result.is_available ? "secondary" : "outline"}>{result.is_available ? "Available" : "Unavailable"}</Badge>
          {result.is_premium && <Badge variant="outline">Premium</Badge>}
          {result.restriction && <Hint>{result.restriction}</Hint>}
        </div>) : <Hint>No results returned.</Hint>}
      </Stack>}
    </section>
  </Stack>;
}
