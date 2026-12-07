import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field, CheckRow } from "../../components/ui/field";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint } from "../../components/ui/text";
import type { HostingerSettings } from "../../api/domainManagement";
import { notify } from "../../lib/notify";

export function HostingerPanel({ settings, reload }: { settings: HostingerSettings; reload: () => Promise<unknown> }) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [credentialId, setCredentialId] = useState(settings.credentialId);
  const [vps, setVps] = useState(String(settings.vpsId ?? ""));
  const [busy, setBusy] = useState(false);
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const servers = useQuery({
    queryKey: ["hostinger-vps", credentialId],
    queryFn: () => api.listHostingerVps(credentialId!),
    enabled: credentialId !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const apiKeys = (credentials.data ?? []).filter((credential) => credential.type === "api_key");
  const vpsOptions = (servers.data?.servers ?? []).map(({ id, hostname }) => ({
    value: String(id), label: hostname ? `${hostname} (${id})` : `VPS ${id}`,
  }));
  if (vps && !vpsOptions.some(({ value }) => value === vps)) {
    vpsOptions.unshift({ value: vps, label: servers.data ? `VPS ${vps} (unavailable)` : `VPS ${vps}` });
  }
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
          await api.saveHostinger({ enabled, credentialId, vpsId: vps ? Number(vps) : null });
          await reload();
          notify.success("Hostinger integration saved.");
        });
      }}>
        <Stack gap={3}>
          <CheckRow control={<Switch checked={enabled} onCheckedChange={setEnabled} disabled={busy} />} title="Enable Hostinger integration" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="API token" htmlFor="hostinger-token" error={credentials.error?.message}
              hint={<Link className="ext-link" to="/settings/credentials">Manage API keys in Credentials</Link>}>
              <AppSelect id="hostinger-token" disabled={busy || credentials.isPending} value={String(credentialId ?? "")}
                options={[
                  { value: "", label: "Select a saved API key" },
                  ...apiKeys.map(({ id, alias }) => ({ value: String(id), label: alias })),
                ]}
                onValueChange={(value) => {
                  const id = value ? Number(value) : null;
                  setCredentialId(id);
                  setVps(id === settings.credentialId ? String(settings.vpsId ?? "") : "");
                }} />
            </Field>
            <Field label="VPS" htmlFor="hostinger-vps" optional error={servers.error?.message}
              hint={servers.data?.servers.length === 0 ? "Hostinger returned no VPS instances." : "Select a VPS to monitor monthly traffic."}>
              <div className="flex flex-wrap gap-2">
                <AppSelect id="hostinger-vps" disabled={busy || credentialId === null} value={vps}
                  options={[{ value: "", label: "No VPS selected" }, ...vpsOptions]} onValueChange={setVps} />
                <Button type="button" variant="outline" disabled={busy || credentialId === null || servers.isFetching}
                  onClick={() => void servers.refetch()}>{servers.isFetching ? "Loading VPS list…" : "Refresh VPS list"}</Button>
              </div>
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || (enabled && credentialId === null)}>Save integration</Button>
          </div>
        </Stack>
      </form>
    </section>
    <section className="card mb-0!">
      <div className="card-title">Monthly VPS traffic</div>
      <Stack gap={3}>
        {!settings.enabled || !settings.vpsId
          ? <Hint>Enable Hostinger and select a VPS to monitor monthly traffic.</Hint>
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
  </Stack>;
}
