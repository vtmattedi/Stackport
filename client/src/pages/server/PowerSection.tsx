import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader, Power } from "lucide-react";
import { api, ApiError } from "../../api/client";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Panel } from "../../components/ui/panel";
import { AppSelect } from "../../components/AppSelect";
import { notify } from "../../lib/notify";
import styles from "./Server.module.scss";

const DELAYS = [
  { value: "0", label: "Now" },
  { value: "1", label: "In 1 minute" },
  { value: "5", label: "In 5 minutes" },
  { value: "15", label: "In 15 minutes" },
];

function untilText(seconds: number): string {
  if (seconds <= 0) return "now";
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `in ${minutes} min ${seconds % 60} s` : `in ${seconds} s`;
}

/** Reboot the machine. The app only asks: a signed request file and a systemd unit on the host do it (see the Power notes in the docs). */
export function PowerSection() {
  const queryClient = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ["system", "power"],
    queryFn: () => api.getPower(),
    // Quick while something is happening, slow otherwise.
    refetchInterval: (query) => (query.state.data?.state.requestPending || query.state.data?.state.rebootScheduled ? 3_000 : 30_000),
    retry: false,
  });
  const [delay, setDelay] = useState("1");
  const [typed, setTyped] = useState("");
  const [interrupt, setInterrupt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const actionIds = data?.preflight.runningActions.map(({ id }) => id).sort().join(",") ?? "";
  useEffect(() => { setInterrupt(false); }, [actionIds]);

  const scheduled = data?.state.rebootScheduled === true;
  useEffect(() => {
    if (!scheduled) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [scheduled]);

  if (!data) return <section className={styles.block}><header><div><h2>Restart the server</h2><p role={error ? "alert" : undefined}>{error ? error.message : "Loading…"}</p></div></header></section>;

  const { state, preflight } = data;
  const schedule = state.schedule;
  const actionsRunning = preflight.runningActions.length;
  const canSubmit = state.available && !error && !state.requestPending && !scheduled && typed.trim() === "reboot" && (actionsRunning === 0 || interrupt) && !busy;

  async function reboot() {
    if (!canSubmit) return;
    setBusy(true);
    try {
      await api.rebootHost({ delayMinutes: Number(delay), confirm: typed.trim(), interruptActions: interrupt });
      notify.success("The server was asked to restart.");
      setTyped("");
      setInterrupt(false);
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["system", "power"] });
    } catch (err) {
      notify.error(err instanceof ApiError ? new Error(err.message) : err, "The restart was not requested");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await api.cancelHostReboot();
      notify.success("Asked the server to cancel the restart.");
      await queryClient.invalidateQueries({ queryKey: ["system", "power"] });
    } catch (err) {
      notify.error(err instanceof ApiError ? new Error(err.message) : err, "The restart was not canceled");
    } finally {
      setBusy(false);
    }
  }

  const rebootAt = scheduled ? schedule?.rebootAt ?? null : null;
  const restarting = rebootAt !== null;
  const stopped = preflight.containersWithoutRestart;
  const setup = (
    <details open={!state.available || state.requestStale}>
      <summary>{state.available ? "From the command line" : "How to set this up"}</summary>
      <div className="mt-3 grid gap-2">
        {!state.available && <p>Run <code className="mono">sudo stackport repair</code> on the server. It adds the key and the service that let this page ask for a restart.</p>}
        {state.requestStale && <p>See if the watcher runs with <code className="mono wrap-anywhere">systemctl status stackport-power.path</code>, or run <code className="mono">sudo stackport repair</code>.</p>}
        {state.available && <p><code className="mono">sudo stackport reboot --in 5</code> does the same over SSH.</p>}
      </div>
    </details>
  );

  return (
    <section className={styles.block} aria-labelledby="power-heading">
      <header>
        <div role="status">
          <h2 id="power-heading">{restarting ? `The server restarts ${untilText(Math.round((rebootAt * 1000 - now) / 1000))}` : state.requestPending ? "Waiting for the server to answer…" : "Restart the server"}</h2>
          <p>{restarting ? `${schedule?.by ? `Asked for by ${schedule.by}. ` : ""}Stackport and every project are down while it does.`
            : state.available ? "The whole machine, not just Stackport. Every site is down for a few minutes." : state.unavailableReason ?? "This page cannot ask for a restart yet."}</p>
        </div>
        {restarting ? <Button type="button" variant="outline" onClick={() => void cancel()} disabled={busy || !!error || state.requestPending}>Cancel the restart</Button>
          : state.available && <Button type="button" variant="outline-destructive" disabled={state.requestPending} onClick={() => setOpen(true)}><Power size={14} />Restart</Button>}
      </header>
      {error && <p role="alert" className="text-destructive!">The state could not be refreshed: {error.message}</p>}
      {state.requestStale && <p role="alert" className="text-destructive!">The server has not picked up the request for more than five minutes.</p>}
      {!state.requestPending && state.lastError && <p role="alert" className="text-destructive!">{scheduled ? "The last request was refused, and the restart still stands" : "The last request was not carried out"}: {state.lastError.detail ?? "no reason was recorded"}</p>}
      {setup}

      <Panel open={open} onOpenChange={setOpen} title="Restart the server" description="Docker brings back the containers that have a restart policy."
        footer={<div className="flex w-full justify-end"><Button type="submit" form="power-form" variant="destructive" disabled={!canSubmit}>{busy ? <Loader size={14} className="spin" /> : <Power size={14} />}Restart the server</Button></div>}>
        <form id="power-form" className="grid gap-5" onSubmit={(event) => { event.preventDefault(); void reboot(); }}>
          {!preflight.dockerRead && <Alert variant="destructive"><AlertTriangle size={14} /><AlertDescription>Docker did not answer, so what follows may be incomplete.</AlertDescription></Alert>}
          {stopped.length > 0 ? (
            <Alert><AlertTriangle size={14} /><AlertTitle>{stopped.length} container{stopped.length === 1 ? " stays" : "s stay"} stopped</AlertTitle>
              <AlertDescription><p>{stopped.length === 1 ? "It has" : "They have"} no <span className="mono">restart:</span> line in the Compose file, so someone has to start {stopped.length === 1 ? "it" : "them"}:</p><p className="mono wrap-anywhere">{stopped.join(", ")}</p></AlertDescription></Alert>
          ) : preflight.dockerRead && <p className="text-sm text-[var(--dim)]">All {preflight.runningContainers} running containers come back by themselves.</p>}
          {actionsRunning > 0 && (
            <Alert variant="destructive"><AlertTriangle size={14} /><AlertTitle>{actionsRunning} {actionsRunning === 1 ? "job is" : "jobs are"} running</AlertTitle>
              <AlertDescription><p className="wrap-anywhere">{preflight.runningActions.map((action) => `${action.kind} (${action.key})`).join(", ")}</p>
                <CheckRow className="mt-2" control={<Checkbox checked={interrupt} onCheckedChange={(checked) => setInterrupt(checked === true)} />} title={actionsRunning === 1 ? "Stop it before it finishes" : "Stop them before they finish"} /></AlertDescription></Alert>
          )}
          <Field label="When" htmlFor="power-delay"><AppSelect id="power-delay" value={delay} onValueChange={setDelay} options={DELAYS} disabled={busy} /></Field>
          <Field label={<>Type <span className="mono">reboot</span> to confirm</>} htmlFor="power-confirm"><Input id="power-confirm" type="text" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" autoCapitalize="none" disabled={busy} /></Field>
        </form>
      </Panel>
    </section>
  );
}
