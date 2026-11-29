import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { ActionProgressEvent, ActionRecord, ActionSummary } from "../api/types";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../lib/queryKeys";
import { useSocket } from "./SocketContext";

type Listener = (record: ActionSummary) => void;

/** Finished records kept so a waiter that starts late still gets its answer. */
const MAX_FINISHED = 200;
/** Finished actions the status strip lists; memory only, so a reload clears them. */
const MAX_RECENT = 20;
const ACTION_STATUS_RETRY_MS = 3_000;
const ACTION_REQUEST_TIMEOUT_MS = 10_000;

/**
 * The client's single view of server actions, fed by the socket's action:started and
 * action:finished events and resynced from GET /actions/running on every (re)connect.
 * While a caller waits, the action endpoint can recover a missed completion event.
 */
class ActionTracker {
  private running = new Map<string, ActionSummary>();
  private finished = new Map<string, ActionSummary>();
  private recent: ActionSummary[] = [];
  private waiters = new Map<string, ((record: ActionSummary) => void)[]>();
  private statusTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private startListeners = new Set<Listener>();
  private finishListeners = new Set<Listener>();

  onStarted(listener: Listener): () => void {
    this.startListeners.add(listener);
    return () => { this.startListeners.delete(listener); };
  }

  onFinished(listener: Listener): () => void {
    this.finishListeners.add(listener);
    return () => { this.finishListeners.delete(listener); };
  }

  runningActions(): ActionSummary[] {
    return [...this.running.values()];
  }

  /** Merges the server's latest estimate into a running action. Ignored when the action is not known to be running (it ended, or this tab has not seen it start). */
  progressed(event: ActionProgressEvent): void {
    const record = this.running.get(event.id);
    if (!record) return;
    const before = record.estimate;
    if (before && before.percent === event.percent && before.etaSeconds === event.etaSeconds) return;
    this.running.set(event.id, { ...record, estimate: { percent: event.percent, etaSeconds: event.etaSeconds, basis: event.basis } });
    this.publishRunning();
  }

  started(record: ActionSummary): void {
    if (this.running.has(record.id) || this.finished.has(record.id)) return;
    this.running.set(record.id, record);
    this.publishRunning();
    if (record.key.startsWith("system:")) void queryClient.invalidateQueries({ queryKey: queryKeys.systemActions });
    for (const listener of this.startListeners) listener(record);
  }

  ended(record: ActionSummary): void {
    if (this.finished.has(record.id)) return;
    if (!this.running.has(record.id)) {
      // Finished before we saw it start (or before this tab loaded): still announce
      // the start first, so listeners see a consistent start/finish pair.
      this.running.set(record.id, record);
      for (const listener of this.startListeners) listener(record);
    }
    this.running.delete(record.id);
    this.finished.set(record.id, record);
    if (this.finished.size > MAX_FINISHED) this.finished.delete(this.finished.keys().next().value!);
    this.publishRunning();
    for (const resolve of this.waiters.get(record.id) ?? []) resolve(record);
    this.waiters.delete(record.id);
    clearTimeout(this.statusTimers.get(record.id));
    this.statusTimers.delete(record.id);
    for (const listener of this.finishListeners) listener(record);
    this.recent = [record, ...this.recent].slice(0, MAX_RECENT);
    this.publishRecent();
    invalidateFor(record);
  }

  /** Actions that finished while this page was open, newest first. */
  recentlyFinished(): ActionSummary[] {
    return this.recent;
  }

  clearRecentlyFinished(): void {
    this.recent = [];
    this.publishRecent();
  }

  /** Resolves with the action's final record once it has finished. */
  waitFor(id: string): Promise<ActionSummary> {
    const done = this.finished.get(id);
    if (done) return Promise.resolve(done);
    return new Promise((resolve) => {
      const pending = this.waiters.get(id);
      if (pending) pending.push(resolve);
      else {
        this.waiters.set(id, [resolve]);
        this.scheduleStatusCheck(id);
      }
    });
  }

  private scheduleStatusCheck(id: string): void {
    const timer = setTimeout(async () => {
      await this.checkStatus(id);
      if (this.waiters.has(id)) this.scheduleStatusCheck(id);
    }, ACTION_STATUS_RETRY_MS);
    this.statusTimers.set(id, timer);
  }

  private async checkStatus(id: string): Promise<void> {
    const record = await api.getAction(id, AbortSignal.timeout(ACTION_REQUEST_TIMEOUT_MS)).catch(() => null);
    if (record && record.status !== "running") this.ended(record);
  }

  /** After (re)connecting: picks up actions started while we weren't listening, and
   *  settles any we were waiting on that ended meanwhile. */
  async resync(): Promise<void> {
    const list = await api.listRunningActions().catch(() => null);
    if (!list) return;
    const ids = new Set(list.map((r) => r.id));
    for (const record of list) this.started(record);
    const vanished = [...new Set([...this.running.keys(), ...this.waiters.keys()])].filter((id) => !ids.has(id));
    await Promise.all(vanished.map((id) => this.checkStatus(id)));
  }

  private publishRunning(): void {
    queryClient.setQueryData(queryKeys.runningActions, this.runningActions());
  }

  private publishRecent(): void {
    queryClient.setQueryData(queryKeys.recentActions, this.recent);
  }
}

/** When an action ends, the data it may have changed is refetched. */
function invalidateFor(record: ActionSummary): void {
  if (record.projectId !== undefined) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(record.projectId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
  }
  if (record.key.startsWith("system:")) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.systemActions });
    void queryClient.invalidateQueries({ queryKey: queryKeys.system });
  }
}

export const actionTracker = new ActionTracker();

/** Waits for an action to end and returns its final record with its stored log. */
export async function waitForActionResult(id: string): Promise<ActionRecord> {
  const final = await actionTracker.waitFor(id);
  const log = await api.getActionLog(id, AbortSignal.timeout(ACTION_REQUEST_TIMEOUT_MS)).catch(() => "");
  return { ...final, log };
}

/** Connects the tracker to the socket. Mount once, inside SocketProvider. */
export function ActionTrackerBridge() {
  const { on, off, connected } = useSocket();

  useEffect(() => {
    const started = (record: ActionSummary) => actionTracker.started(record);
    const finished = (record: ActionSummary) => actionTracker.ended(record);
    on<ActionSummary>("action:started", started);
    const progressed = (event: ActionProgressEvent) => actionTracker.progressed(event);
    on<ActionSummary>("action:finished", finished);
    on<ActionProgressEvent>("action:progress", progressed);
    return () => {
      off<ActionSummary>("action:started", started);
      off<ActionSummary>("action:finished", finished);
      off<ActionProgressEvent>("action:progress", progressed);
    };
  }, [on, off]);

  useEffect(() => {
    if (connected) void actionTracker.resync();
  }, [connected]);

  return null;
}

/** Every action running on the server right now, kept current by socket events. */
export function useRunningActionRecords(): ActionSummary[] {
  const { data } = useQuery({
    queryKey: queryKeys.runningActions,
    queryFn: () => actionTracker.runningActions(),
    staleTime: Infinity,
    initialData: () => actionTracker.runningActions(),
  });
  return data;
}

/** Actions that finished while this page was open, newest first (memory only). */
export function useRecentlyFinishedActions(): ActionSummary[] {
  const { data } = useQuery({
    queryKey: queryKeys.recentActions,
    queryFn: () => actionTracker.recentlyFinished(),
    staleTime: Infinity,
    initialData: () => actionTracker.recentlyFinished(),
  });
  return data;
}
