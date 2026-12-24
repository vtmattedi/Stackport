import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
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
      <h2 className="text-[15px] font-semibold">Traffic allowance this month</h2>
      {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert> : <Hint>Loading…</Hint>}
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
    catch (error) { notify.error(error, "The traffic could not be checked"); }
    finally { await status.refetch(); setBusy(false); }
  }

  const connected = settings.enabled && settings.hasToken && settings.vpsId;
  return (
    <section className="card mb-0! grid gap-3" aria-labelledby="vps-traffic-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="vps-traffic-heading" className="text-[15px] font-semibold">Traffic allowance this month</h2>
        {connected && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => void refresh()}>{busy ? "Checking…" : "Check now"}</Button>}
      </div>
      {!connected ? <Hint>Choose a VPS under <Link className="ext-link" to="/settings/credentials#hostinger">Hostinger</Link> to see how much of its traffic is used.</Hint>
        : usage && coverage ? <>
          <div role="meter" aria-label="Monthly traffic used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percentage)} aria-valuetext={`About ${percentage.toFixed(1)}%`} className="h-2 overflow-hidden rounded-full bg-muted">
            <div className={percentage >= 90 ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${Math.min(100, percentage)}%` }} />
          </div>
          <p className="text-sm">About {percentage.toFixed(1)}%: {gb(used)} of {gb(usage.allowanceBytes)} GB. <span className="text-[var(--dim)]">{settings.usageError ? "Last complete check" : "Checked"} {new Date(usage.observedAt).toLocaleString()}. You are told at 50%, 75% and 90%.</span></p>
        </> : <Hint>Hostinger has not reported enough of this month yet.</Hint>}
      {settings.usageError && <Alert variant="destructive"><AlertDescription>{settings.usageError}</AlertDescription></Alert>}
    </section>
  );
}
