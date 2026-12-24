import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { useHostingerSettings } from "../../hooks/useHostingerSettings";
import { notify } from "../../lib/notify";

export function HostingerTraffic({ linked = false }: { linked?: boolean }) {
  const status = useHostingerSettings();
  const [busy, setBusy] = useState(false);
  const settings = status.data;
  if (!linked && (!settings?.enabled || !settings.hasToken || !settings.vpsId)) return null;
  if (!settings) {
    return linked && <section className="card">
      <div className="card-title">Monthly VPS traffic</div>
      {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert> : <Hint>Loading VPS traffic…</Hint>}
    </section>;
  }
  const usage = settings.usage;
  const coverage = usage?.coverage;
  const used = usage ? usage.incomingBytes + usage.outgoingBytes : 0;
  const percentage = usage && coverage ? used * 100 / usage.allowanceBytes : 0;
  const gb = (bytes: number) => (bytes / 1e9).toLocaleString(undefined, { maximumFractionDigits: 2 });

  async function refresh() {
    setBusy(true);
    try { await api.refreshHostinger(); }
    catch (error) { notify.error(error, "Could not refresh VPS traffic"); }
    finally { await status.refetch(); setBusy(false); }
  }

  return (
    <section className="card" aria-label="Monthly VPS traffic">
      <div className="card-title">Monthly VPS traffic</div>
      <Stack gap={3}>
        {!settings.enabled || !settings.hasToken || !settings.vpsId
          ? <Hint>Enable Hostinger and select a VPS under <Link className="ext-link" to="/settings/credentials#hostinger">Hostinger integration</Link>.</Hint>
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
              <Button variant="outline" type="button" disabled={busy} onClick={() => void refresh()}>{busy ? "Refreshing traffic…" : "Refresh traffic"}</Button>
              <Hint>Alerts at 50%, 75% and 90%. <Link className="ext-link" to="/settings/notifications?view=push">Browser push settings</Link></Hint>
            </div>
          </>}
      </Stack>
    </section>
  );
}
