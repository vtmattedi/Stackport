import { logger } from "../../shared/logger";
import { collectStatus, type CollectedState } from "./collect";
import { clean, STATUS_SECTIONS, type Alert, type StatusSection, type StatusSnapshot } from "./types";

/**
 * The one place the live status is computed. It looks at the app every `INTERVAL_MS` and tells each
 * subscriber which sections changed. Transports scope what they are given to what their token may see; the hub itself
 * knows nothing about tokens.
 *
 * It never invents data. If nothing has been collected yet, `current()` fails rather than returning an empty snapshot that a reader would
 * take as "no projects, no alerts"; and `ageSeconds()` says how old the data is, so a collector that keeps failing shows up as old data
 * instead of as a quiet, healthy-looking stream.
 */

const INTERVAL_MS = 10_000;
/** How long `refreshSoon` waits for more of the same. */
const SOON_MS = 250;
/** A snapshot older than this is collected again for a new subscriber instead of being sent as it is. */
const FRESH_MS = 12_000;
/** A collection that has not finished by now is given up on, so one stalled Docker call cannot freeze every later one. */
const COLLECT_TIMEOUT_MS = 20_000;

export type SectionUpdate = { [S in StatusSection]: { section: S; data: StatusSnapshot[S] } }[StatusSection];
type Listener = (update: SectionUpdate) => void;

export class StatusHub {
  private listeners = new Set<Listener>();
  private reportListeners = new Set<() => void>();
  private timer: NodeJS.Timeout | null = null;
  private latest: StatusSnapshot | null = null;
  private groups = new Map<number, string | null>();
  private collectedAt = 0;
  private collectionFailed = false;
  private lastAttemptAt = 0;
  private generation = 0;
  private sent = new Map<StatusSection, string>();
  private firstSeen = new Map<string, string>();
  private inFlight: Promise<void> | null = null;
  private groupChangesDuringCollection: Map<number, string | null> | null = null;
  private alwaysOn = false;
  private soon: NodeJS.Timeout | null = null;

  constructor(
    private readonly collector: () => Promise<CollectedState> = collectStatus,
    private readonly timeoutMs: number = COLLECT_TIMEOUT_MS,
  ) {}

  /** Listeners can also start an isolated hub when the background collector is not running. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    this.schedule();
    return () => {
      this.listeners.delete(listener);
      this.stopIfIdle();
    };
  }

  subscribeReport(listener: () => void): () => void {
    this.reportListeners.add(listener);
    this.schedule();
    return () => {
      this.reportListeners.delete(listener);
      this.stopIfIdle();
    };
  }

  private stopIfIdle(): void {
    if (!this.alwaysOn && this.listeners.size === 0 && this.reportListeners.size === 0) this.stop();
  }

  start(): void {
    this.alwaysOn = true;
    this.schedule();
    void this.refresh();
  }

  private schedule(): void {
    if (!this.timer) {
      this.timer = setInterval(() => { void this.refresh(); }, INTERVAL_MS);
      this.timer.unref();
    }
  }

  /** What was last collected, without collecting; null when nothing is subscribed or nothing has been collected. Transports use it to scope an update. */
  peek(): StatusSnapshot | null {
    return this.latest;
  }

  /** Each project's group exactly as stored (the snapshot's own `group` is cut for the wire), for deciding what a group-limited token may see. */
  rawGroups(): ReadonlyMap<number, string | null> {
    return this.groups;
  }

  /** How old the data is, in seconds; null when there is none. A stream whose collector keeps failing says so here. */
  ageSeconds(): number | null {
    return this.latest ? Math.round((Date.now() - this.collectedAt) / 1000) : null;
  }

  /** A failed refresh does not turn the last good snapshot into current data. */
  hasFreshSnapshot(): boolean {
    return this.latest !== null && !this.collectionFailed && Date.now() - this.collectedAt <= FRESH_MS;
  }

  /** The current state, collected now when what is held is stale. Fails when there is nothing to report: an empty answer would read as "all clear". */
  async current(): Promise<StatusSnapshot> {
    if (!this.hasFreshSnapshot() && (!this.alwaysOn || !this.collectionFailed || Date.now() - this.lastAttemptAt >= INTERVAL_MS)) await this.refresh();
    if (!this.latest) throw new Error("status could not be collected");
    return this.latest;
  }

  stop(): void {
    this.alwaysOn = false;
    this.generation++;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.soon) { clearTimeout(this.soon); this.soon = null; }
    this.latest = null;
    this.collectionFailed = false;
    this.lastAttemptAt = 0;
    this.groups = new Map();
    this.sent.clear();
    this.firstSeen.clear();
  }

  /** Collects once (several callers share it) and notifies the subscribers of what changed. */
  refresh(): Promise<void> {
    this.inFlight ??= this.collect().then(() => this.publishReport()).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  /** Something happened that the next round would only show in a few seconds. Several calls in a row make one collection, and it starts after they did. */
  refreshSoon(): void {
    if (this.soon || !this.timer) return;
    this.soon = setTimeout(() => {
      const running = this.inFlight;
      const next = (): void => { this.soon = null; if (this.timer) void this.refresh(); };
      if (running) void running.then(next, next);
      else next();
    }, SOON_MS);
    this.soon.unref();
  }

  /** Metadata can change between samples. Apply committed membership immediately and keep sample age intact. */
  organizationChanged(groupChanges: ReadonlyMap<number, string | null>): void {
    if (groupChanges.size > 0) {
      for (const [id, group] of groupChanges) this.groupChangesDuringCollection?.set(id, group);
      this.applyGroups(groupChanges);
      this.publishSection("projects");
    }
    this.publishReport();
  }

  private applyGroups(changes: ReadonlyMap<number, string | null>): void {
    if (!this.latest || changes.size === 0) return;
    const projects = this.latest.projects.map((project) => {
      if (!changes.has(project.id)) return project;
      const group = changes.get(project.id) ?? null;
      this.groups.set(project.id, group);
      return { ...project, group: group ? clean(group) : null };
    });
    this.latest = { ...this.latest, projects };
  }

  private publishReport(): void {
    for (const listener of this.reportListeners) {
      try { listener(); }
      catch (err) { logger.warn({ err }, "status.report-listener-failed"); }
    }
  }

  private publishSection(section: StatusSection): void {
    if (!this.latest) return;
    // eslint-disable-next-line security/detect-object-injection -- the key is one of the fixed section names.
    const data = this.latest[section];
    const serialized = JSON.stringify(section === "projects" ? [data, [...this.groups]] : data);
    if (this.sent.get(section) === serialized) return;
    this.sent.set(section, serialized);
    for (const listener of this.listeners) {
      try { listener({ section, data } as SectionUpdate); }
      catch (err) { logger.warn({ err: err instanceof Error ? err.message : String(err) }, "status.listener-failed"); }
    }
  }

  private async withTimeout(): Promise<CollectedState> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("collection timed out")), this.timeoutMs); });
    try {
      return await Promise.race([this.collector(), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async collect(): Promise<void> {
    const generation = this.generation;
    const changes = new Map<number, string | null>();
    this.groupChangesDuringCollection = changes;
    this.lastAttemptAt = Date.now();
    try {
      const { snapshot, conditions, groups } = await this.withTimeout();
      if (generation !== this.generation) return;
      const now = new Date().toISOString();
      const alerts: Alert[] = conditions.map((condition) => ({ ...condition, since: this.firstSeen.get(condition.id) ?? now }));
      // Forget the conditions that no longer hold, so one that comes back later has a new `since`.
      const live = new Set(alerts.map((alert) => alert.id));
      for (const id of [...this.firstSeen.keys()]) if (!live.has(id)) this.firstSeen.delete(id);
      for (const alert of alerts) this.firstSeen.set(alert.id, alert.since);

      this.latest = { ...snapshot, alerts };
      this.groups = groups;
      this.applyGroups(changes);
      this.collectedAt = Date.now();
      this.collectionFailed = false;
      for (const section of STATUS_SECTIONS) this.publishSection(section);
    } catch (err) {
      if (generation !== this.generation) return;
      this.collectionFailed = true;
      // Keep the last good state (its age grows); the next tick tries again.
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "status.collect-failed");
    } finally {
      if (this.groupChangesDuringCollection === changes) this.groupChangesDuringCollection = null;
    }
  }
}

export const statusHub = new StatusHub();
