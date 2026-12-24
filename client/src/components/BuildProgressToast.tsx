import { useEffect, useState } from "react";
import { useBuildProgress } from "../hooks/useBuildProgress";
import { formatElapsed, formatEta } from "../lib/format";
import type { BuildPhase } from "../api/types";

const PHASE_LABELS: Record<BuildPhase, string> = {
  preparing: "Preparing",
  pulling: "Pulling",
  building: "Building",
  deploying: "Deploying",
  starting: "Starting",
};

interface BuildProgressToastProps {
  projectId: number;
  title: string;
  initialPhase: BuildPhase | null;
  initialProgress: number | null;
  startedAt: string;
  /** Fires once, the moment we learn the action finished. `ok` is best-effort from
   *  whichever signal triggered it — callers still fetch the final ActionRecord
   *  separately (see trackBuildProgressToast) for the full success/fail detail. */
  onDone: (ok: boolean) => void;
}

/**
 * Toast body for a running project build or deploy: a progress bar and a clock. Created once per
 * action and never re-created with new props, because the toast library does not promise to keep a
 * replaced body mounted; it follows the build itself instead.
 */
export function BuildProgressToast({ projectId, title, initialPhase, initialProgress, startedAt, onDone }: BuildProgressToastProps) {
  const { phase, percent: pct, etaSeconds } = useBuildProgress(projectId, { phase: initialPhase, progress: initialProgress }, onDone);
  const [elapsedMs, setElapsedMs] = useState(() => Date.now() - new Date(startedAt).getTime());

  useEffect(() => {
    const startedAtMs = new Date(startedAt).getTime();
    setElapsedMs(Date.now() - startedAtMs);
    const timer = window.setInterval(() => setElapsedMs(Date.now() - startedAtMs), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const eta = formatEta(etaSeconds);

  return (
    <div className="build-progress-toast">
      <div className="build-progress-toast-row">
        <span className="build-progress-toast-title">{title}</span>
        <span className="build-progress-toast-elapsed mono">{formatElapsed(elapsedMs)}</span>
      </div>
      <div className="build-progress-toast-row">
        <div className="build-progress-toast-bar" role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
          <div className="build-progress-toast-bar-fill" style={{ width: `${pct ?? 0}%` }} />
        </div>
        <span className="build-progress-toast-pct mono">
          {PHASE_LABELS[phase ?? "preparing"]}{pct != null ? ` ~${pct}%` : ""}{eta ? ` · ${eta}` : ""}
        </span>
      </div>
    </div>
  );
}
