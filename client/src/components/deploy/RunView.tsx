import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { ActionSummary, Instance } from "../../api/types";
import { waitForActionResult } from "../../context/ActionTracker";
import { useActionOutput } from "../../hooks/useActionOutput";
import { useBuildProgress } from "../../hooks/useBuildProgress";
import { isCancelableProjectAction } from "../../lib/actionLabels";
import { deploySteps, failureLines, type DeployStep, type StepState } from "../../lib/deploySteps";
import { formatElapsed, formatEta } from "../../lib/format";
import { notify } from "../../lib/notify";
import { cn } from "../../lib/utils";
import styles from "./DeployPanel.module.scss";

const VERBS: Record<string, [doing: string, done: string, failed: string]> = {
  restart: ["Restarting", "has restarted", "did not restart"],
  rollback: ["Restoring", "is restored", "could not be restored"],
  pull: ["Fetching", "has the latest code", "could not be fetched"],
  stop: ["Stopping", "has stopped", "did not stop"],
  build: ["Building", "is built", "could not be built"],
  "redeploy-service": ["Rebuilding a container of", "has its container rebuilt", "could not rebuild its container"],
  "drop-volumes": ["Deleting container data of", "has that container's data deleted", "could not delete the container's data"],
  backup: ["Backing up", "is backed up", "was not backed up"],
  "backup-recovery": ["Restarting", "runs again after the backup", "did not start again after the backup"],
  move: ["Moving", "has moved", "did not move"],
  network: ["Changing the network of", "has its network changed", "could not change its network"],
  "domain-route": ["Changing a hostname of", "has its hostname changed", "could not change its hostname"],
  "domain-rename": ["Changing a hostname of", "has its hostname changed", "could not change its hostname"],
  "domain-add": ["Adding a hostname to", "has a new hostname", "could not add the hostname"],
  "stop-purge": ["Deleting the data of", "has no data left", "could not be cleaned"],
};
const DEPLOYS = new Set(["deploy", "compose", "recreate", "force-rebuild", "upload"]);
const OTHER: [string, string, string] = ["Working on", "is done", "did not finish its action"];
const DEPLOYING: [string, string, string] = ["Deploying", "is live", "was not deployed"];

export interface Run {
  title: string;
  subtitle?: string;
  steps: DeployStep[];
  /** Null while it runs. */
  ok: boolean | null;
  percent: number | null;
  etaSeconds: number | null;
  elapsedMs: number;
  log: string;
  cancelled: boolean;
  cancelling: boolean;
  cancel?: () => void;
}

/** Follows one run from wherever it is to its end. */
export function useRun(action: ActionSummary, instance: Instance): Run {
  const [result, setResult] = useState<{ ok: boolean; cancelled: boolean; endedAt: number } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { text: log } = useActionOutput(action.id);
  const { phase, percent, etaSeconds } = useBuildProgress(instance.id, action);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let mounted = true;
    void waitForActionResult(action.id).then((final) => {
      if (mounted) setResult({ ok: final.ok === true, cancelled: final.meta?.["cancelledByUser"] === true, endedAt: Date.now() });
    });
    return () => { mounted = false; };
  }, [action.id]);
  useEffect(() => {
    if (result) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [result]);

  async function cancel() {
    setCancelling(true);
    try {
      if (!(await api.cancelProjectAction(instance.id, action.id)).ok) throw new Error("It cannot be interrupted at this stage.");
    } catch (error) {
      setCancelling(false);
      notify.error(error, "Could not cancel");
    }
  }

  const ok = result ? result.ok : null;
  const cancelled = result?.cancelled ?? false;
  const steps = deploySteps({ kind: action.kind, phase, healthCheck: !!instance.healthCheckEndpoint, log, ok });
  const [doing, done, failed] = VERBS[action.kind] ?? (DEPLOYS.has(action.kind) ? DEPLOYING : OTHER);
  return {
    title: ok === null ? `${doing} ${instance.name}` : ok ? `${instance.name} ${done}` : cancelled ? "Cancelled" : `${instance.name} ${failed}`,
    subtitle: ok === false ? whatItMeans(steps, instance, cancelled) : undefined,
    steps, ok, percent, etaSeconds, log, cancelled, cancelling,
    elapsedMs: (result?.endedAt ?? now) - Date.parse(action.startedAt),
    cancel: isCancelableProjectAction(action.kind) ? () => void cancel() : undefined,
  };
}

/** Whether the site is affected, which is the first thing to know about a failure. */
function whatItMeans(steps: DeployStep[], instance: Instance, cancelled: boolean): string | undefined {
  const at = steps.find((step) => step.state === "failed")?.id;
  // Only for what goes through the steps of a deploy; about the others it would be a guess.
  if (at === "run") return undefined;
  if (at === "fetch" || at === "build") return "Nothing was replaced. What was running before is still running.";
  if (at === "health") return instance.autoRollbackUnhealthy
    ? "The new version did not pass its health check, so the one before it is put back."
    : "The new version runs but did not pass its health check. Restore the one before it, or look at the logs.";
  return cancelled ? "It stopped while containers were being replaced. Check that the site answers."
    : "It failed while containers were being replaced, so the site may be down.";
}

export function RunView({ run }: { run: Run }) {
  const { steps, ok, log } = run;
  const why = ok === false && !run.cancelled ? failureLines(log) : [];
  return (
    <div className={styles.run}>
      <Stage steps={steps} ok={ok} />
      <ol className={styles.steps} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step) => <li key={step.id} data-state={step.state} aria-current={step.state === "now" ? "step" : undefined}>{step.label}<span className="sr-only">{{ done: ", done", now: ", in progress", next: "", failed: ", failed" }[step.state]}</span></li>)}
      </ol>
      <p className={styles.clock} role="status">
        {ok === null ? [run.percent ? `${run.percent}%` : null, formatEta(run.etaSeconds)].filter(Boolean).join(", ") || "Working" : ok ? "Finished" : "Stopped"}
        <span className="mono">{formatElapsed(run.elapsedMs)}</span>
      </p>
      {why.length > 0 && <div className={styles.why}><h3>What went wrong</h3><pre>{why.join("\n")}</pre></div>}
      {ok === null ? <Output log={log} /> : log && <details className={styles.details}><summary>Full output</summary><Output log={log} /></details>}
    </div>
  );
}

/** The same picture for work that is several runs in a row, such as setting a new project up. */
export function StepsView({ steps, ok, log }: { steps: { id: string; label: string; state: StepState }[]; ok: boolean | null; log: string }) {
  const why = ok === false ? failureLines(log) : [];
  return (
    <div className={styles.run}>
      <Stage steps={steps} ok={ok} />
      <ol className={styles.list}>{steps.map((step) => <li key={step.id} data-state={step.state} aria-current={step.state === "now" ? "step" : undefined}>{step.label}<span>{{ done: "Done", now: "Working", next: "", failed: "Failed" }[step.state]}</span></li>)}</ol>
      {why.length > 0 && <div className={styles.why}><h3>What went wrong</h3><pre>{why.join("\n")}</pre></div>}
      {ok === null ? <Output log={log} /> : log && <details className={styles.details}><summary>Full output</summary><Output log={log} /></details>}
    </div>
  );
}

/** The build output, kept at its end unless the reader has scrolled up. */
function Output({ log }: { log: string }) {
  const box = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useEffect(() => { if (box.current && pinned.current) box.current.scrollTop = box.current.scrollHeight; }, [log]);
  return <pre ref={box} className={styles.log} tabIndex={0} aria-label="Output"
    onScroll={(event) => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>{log || "Waiting for output…"}</pre>;
}

const MIN_PLATES = 3;

/** The logo's plates, dropped into place one step at a time: the deploy as something being built. */
function Stage({ steps, ok }: { steps: { state: StepState }[]; ok: boolean | null }) {
  const plates = Math.max(MIN_PLATES, steps.length);
  const done = steps.filter((step) => step.state === "done").length;
  const landed = ok ? plates : Math.floor((done / steps.length) * plates);
  const top = 21 - plates * 7;
  return (
    <div className={cn(styles.stage, ok === true && styles.stageDone, ok === false && styles.stageFailed)} aria-hidden="true">
      <svg viewBox={`-3 ${top - 6} 43 ${plates * 7 + 25}`}>
        {Array.from({ length: plates }, (_, index) => {
          const y = 24 - index * 7;
          const state = index < landed ? "in" : index === landed ? "next" : "out";
          return (
            <g key={index} className={styles.plate} data-state={state} style={{ "--i": index } as React.CSSProperties}>
              <path d={`M2 ${y}l14 7 14-7v3l-14 7-14-7z`} className={styles.edge} />
              <path d={`M16 ${y - 7}l14 7-14 7-14-7z`} className={styles.face} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
