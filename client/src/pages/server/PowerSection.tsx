import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, Loader, Power, RefreshCw } from "lucide-react";
import { api, ApiError } from "../../api/client";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { AppSelect } from "../../components/AppSelect";
import { Disclosure } from "../../components/Disclosure";
import { SubShellSectionHeader } from "../../components/SubShell";
import { notify } from "../../lib/notify";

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
  const { data, error, isFetching, refetch } = useQuery({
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
  const [now, setNow] = useState(() => Date.now());
  const actionIds = data?.preflight.runningActions.map(({ id }) => id).sort().join(",") ?? "";
  useEffect(() => { setInterrupt(false); }, [actionIds]);

  const scheduled = data?.state.rebootScheduled === true;
  useEffect(() => {
    if (!scheduled) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [scheduled]);

  const header = (
    <SubShellSectionHeader
      title="Power"
      icon={Power}
      description="Review what a reboot interrupts, then schedule it on the host."
      actions={(
        <Button type="button" variant="outline" size="xs" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw size={13} className={isFetching ? "spin" : undefined} />
          Refresh
        </Button>
      )}
    />
  );

  if (error && !data) return <>{header}<Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error.message}</AlertDescription></Alert></>;
  if (!data) return <>{header}<Loader size={14} className="spin" /></>;

  const { state, preflight } = data;
  const schedule = state.schedule;
  const actionsRunning = preflight.runningActions.length;
  const canSubmit = state.available && !error && !state.requestPending && !scheduled && typed.trim() === "reboot" && (actionsRunning === 0 || interrupt) && !busy;

  async function reboot() {
    if (!canSubmit) return;
    setBusy(true);
    try {
      await api.rebootHost({ delayMinutes: Number(delay), confirm: typed.trim(), interruptActions: interrupt });
      notify.success("The host has been asked to reboot.");
      setTyped("");
      setInterrupt(false);
      await queryClient.invalidateQueries({ queryKey: ["system", "power"] });
    } catch (err) {
      notify.error(err instanceof ApiError ? new Error(err.message) : err, "Could not request the reboot");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await api.cancelHostReboot();
      notify.success("Asked the host to cancel the reboot.");
      await queryClient.invalidateQueries({ queryKey: ["system", "power"] });
    } catch (err) {
      notify.error(err instanceof ApiError ? new Error(err.message) : err, "Could not cancel");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {header}
      <Stack gap={4}>
        {error && <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>Could not refresh the reboot status. Check the connection and refresh.</AlertDescription></Alert>}
        {scheduled && schedule?.rebootAt && (
          <Alert role="status">
            <AlertTriangle size={14} />
            <AlertTitle>A reboot is scheduled</AlertTitle>
            <AlertDescription>
              <p>The machine reboots {untilText(Math.round((schedule.rebootAt * 1000 - now) / 1000))}{schedule.by ? `, as asked by ${schedule.by}` : ""}. Stackport and every project go down while it restarts.</p>
              <div className="form-actions mt-2"><Button type="button" variant="outline" size="sm" onClick={() => void cancel()} disabled={busy || !!error || state.requestPending}>Cancel the reboot</Button></div>
            </AlertDescription>
          </Alert>
        )}
        {state.requestPending && (
          <Alert role="status"><Loader size={14} className="spin" /><AlertDescription>Waiting for the host to pick up the request…</AlertDescription></Alert>
        )}
        {state.requestStale && (
          <Alert variant="destructive">
            <AlertCircle size={14} />
            <AlertTitle>The host is not picking up requests</AlertTitle>
            <AlertDescription>A request has been waiting for more than five minutes. Review host setup below. A new request replaces the stale one.</AlertDescription>
          </Alert>
        )}
        {!state.requestPending && state.lastError && (
          <Alert variant="destructive">
            <AlertCircle size={14} />
            <AlertTitle>{scheduled ? "The host refused the last request, and the scheduled reboot still stands" : "The host did not act on the last request"}</AlertTitle>
            <AlertDescription>{state.lastError.detail ?? "No reason was recorded."}</AlertDescription>
          </Alert>
        )}

        <section className="card" aria-labelledby="power-ready-heading">
          <h3 id="power-ready-heading" className="card-title">Reboot prerequisites</h3>
          <Stack gap={2}>
            {state.prerequisites ? <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
              <dt>Request signing key</dt><dd>{state.prerequisites.signingKey ? "Configured" : "Missing"}</dd>
              <dt>Host power service</dt><dd>{state.prerequisites.hostSetup ? "Setup complete" : "Setup required"}</dd>
            </dl> : <Hint>{state.available ? "Host setup is ready." : state.unavailableReason}</Hint>}
            {!state.available && <Hint>Complete host setup before requesting a reboot here.</Hint>}
          </Stack>
        </section>

        {state.available && !scheduled && !state.requestPending && (
          <section className="card" aria-labelledby="power-action-heading">
            <h3 id="power-action-heading" className="card-title"><Power size={13} />Reboot this machine</h3>
            <Stack gap={4}>
              <Stack gap={2}>
                <Prose>A reboot stops Stackport and every project, then brings back what Docker restarts by itself.</Prose>
                <Hint>
                  Containers whose Compose file sets no <span className="mono">restart:</span> policy stay stopped until someone starts them.
                  {" "}{preflight.dockerRead ? `${preflight.runningContainers} containers are running now.` : "Docker could not be read, so the lists below are incomplete."}
                </Hint>
              </Stack>

              {preflight.containersWithoutRestart.length > 0 && (
                <Alert>
                  <AlertTriangle size={14} />
                  <AlertTitle>{preflight.containersWithoutRestart.length} running {preflight.containersWithoutRestart.length === 1 ? "container has" : "containers have"} no restart policy</AlertTitle>
                  <AlertDescription><span className="mono">{preflight.containersWithoutRestart.join(", ")}</span> will stay stopped after the reboot.</AlertDescription>
                </Alert>
              )}
              {actionsRunning > 0 && (
                <Alert variant="destructive">
                  <AlertTriangle size={14} />
                  <AlertTitle>{actionsRunning} {actionsRunning === 1 ? "action is" : "actions are"} running</AlertTitle>
                  <AlertDescription>
                    <p className="wrap-anywhere">{preflight.runningActions.map((action) => `${action.kind} (${action.key})`).join(", ")}. A reboot stops them before they finish.</p>
                    <CheckRow className="mt-2" control={<Checkbox checked={interrupt} onCheckedChange={(checked) => setInterrupt(checked === true)} />} title="Allow interruption of these actions" />
                  </AlertDescription>
                </Alert>
              )}

              <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void reboot(); }}>
                <div className="form-fields">
                  <Field label="When" htmlFor="power-delay">
                    <AppSelect id="power-delay" value={delay} onValueChange={setDelay} options={DELAYS} disabled={busy} />
                  </Field>
                  <Field label={<>Type <span className="mono">reboot</span> to confirm</>} htmlFor="power-confirm">
                    <Input id="power-confirm" type="text" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" disabled={busy} />
                  </Field>
                </div>
                <div className="form-actions"><Button type="submit" variant="destructive" disabled={!canSubmit}>
                  {busy ? <Loader size={14} className="spin" /> : <Power size={14} />} Request reboot
                </Button></div>
              </form>
            </Stack>
          </section>
        )}

        <Disclosure title="Host setup and SSH" defaultOpen={!state.available || state.requestStale}>
          <Stack gap={2}>
            <Prose>Run <code className="mono">sudo stackport repair</code> on the server to set up the signing key and host power service.</Prose>
            <Hint>Check the request watcher with <code className="mono wrap-anywhere">systemctl status stackport-power.path</code>.</Hint>
            <Hint>Over SSH, <code className="mono">sudo stackport reboot --in 5</code> previews what will stay stopped and asks you to type REBOOT.</Hint>
          </Stack>
        </Disclosure>
      </Stack>
    </>
  );
}
