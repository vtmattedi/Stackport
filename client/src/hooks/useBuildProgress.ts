import { useEffect, useRef, useState } from "react";
import { useSocket } from "../context/SocketContext";
import type { BuildPhase, ProjectActionsSnapshot, ProjectBuildProgressEvent } from "../api/types";

/** The server knows one subscription per connection, and a toast can end while the panel for the same run is open,
 *  so only the last one out unsubscribes. */
const followers = new Map<number, number>();

export interface BuildProgress {
  phase: BuildPhase | null;
  /** 0 to 100, or null when there is nothing to base a number on. */
  percent: number | null;
  etaSeconds: number | null;
}

/**
 * How far a project's running build is, live. Also reads `project:deploy:sync`, the snapshot the server
 * sends in answer to `deploy:subscribe`: a fast build can end before this has mounted, and only the
 * snapshot then says so.
 */
export function useBuildProgress(projectId: number, initial: { phase: BuildPhase | null; progress: number | null }, onDone?: (ok: boolean) => void): BuildProgress {
  const { emit, on, off } = useSocket();
  const [phase, setPhase] = useState(initial.phase);
  const [progress, setProgress] = useState(initial.progress);
  const [estimate, setEstimate] = useState<{ percent: number; etaSeconds: number | null } | null>(null);
  const doneFired = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    const fireDone = (ok: boolean) => {
      if (doneFired.current) return; // the live event and the snapshot can both say it
      doneFired.current = true;
      onDoneRef.current?.(ok);
    };
    const progressHandler = (event: ProjectBuildProgressEvent) => {
      if (event.projectId !== projectId) return;
      setPhase(event.phase);
      setProgress(event.progress);
      if (event.percent !== undefined) setEstimate({ percent: event.percent, etaSeconds: event.etaSeconds ?? null });
      // The estimate stops at 95 while running; the final event is the parser's own (100% on success), so the estimate steps aside for it.
      if (event.done) { setEstimate(null); fireDone(event.ok ?? false); }
    };
    const syncHandler = (snapshot: ProjectActionsSnapshot) => {
      const record = snapshot.repo;
      if (!record || record.projectId !== projectId) return;
      setPhase(record.phase);
      setProgress(record.progress);
      if (record.status !== "running") fireDone(record.ok ?? false);
    };
    // Listening starts before subscribing, so the immediate answer is not missed.
    on<ProjectBuildProgressEvent>("project:build-progress", progressHandler);
    on<ProjectActionsSnapshot>("project:deploy:sync", syncHandler);
    followers.set(projectId, (followers.get(projectId) ?? 0) + 1);
    emit("deploy:subscribe", projectId);
    return () => {
      off<ProjectBuildProgressEvent>("project:build-progress", progressHandler);
      off<ProjectActionsSnapshot>("project:deploy:sync", syncHandler);
      const left = (followers.get(projectId) ?? 1) - 1;
      if (left > 0) { followers.set(projectId, left); return; }
      followers.delete(projectId);
      emit("deploy:unsubscribe", projectId);
    };
  }, [projectId, emit, on, off]);

  // The estimator weighs the whole run; the raw step fraction only covers the build step, so it is the fallback.
  return { phase, percent: estimate ? estimate.percent : progress != null ? Math.round(progress * 100) : null, etaSeconds: estimate?.etaSeconds ?? null };
}
