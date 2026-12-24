import { logger } from "../../shared/logger";
import { NGINX_CONTAINER, upstreamAlias } from "../../shared/ingressNames";
import { listAllRoutableProjectDomains } from "../ingress/domains";
import { classifyProbe, dockerExec, PROBE_SCRIPT, type DockerExec, type RouteFailure } from "../ingress/health";
import { listIsolatedProjectIds } from "../ingress/isolationState";
import type { RouteFacts } from "./projectState";

/**
 * Asks Nginx, about once a minute, whether it reaches every routed service of the projects that run. All of them are tried in one
 * `docker exec`, at the same time. A failure counts once a second look confirms it. When the look itself fails (Nginx is stopped, Docker is
 * busy), nothing is known, and nothing is claimed.
 */

const INTERVAL_MS = 60_000;
/** While a route fails: to confirm it, and then to see it come back. */
const RECHECK_MS = 10_000;
/** Routes tried in one command. */
const BATCH = 40;

export interface Target { instanceId: number; service: string; port: number; alias: string }

const FAILURES = new Map<RouteFailure, string>([
  ["name-does-not-resolve", "it is not on the proxy's network"],
  ["connection-refused", "connection refused"],
  ["timed-out", "no answer"],
]);

/** Each route runs the single-route script in a subshell of its own and prints "<index> <exit code>". Names stay arguments, never script text. */
const BATCH_SCRIPT = `probe() ( ${PROBE_SCRIPT}; ); while [ $# -ge 3 ]; do ( probe "$2" "$3"; echo "$1 $?" ) & shift 3; done; wait`;

function routedServices(): Target[] {
  const isolated = new Set(listIsolatedProjectIds());
  const targets = new Map<string, Target>();
  for (const [instanceId, domains] of listAllRoutableProjectDomains()) {
    for (const { service, containerPort } of domains) {
      if (!service || !containerPort) continue;
      const alias = upstreamAlias(instanceId, service, isolated.has(instanceId));
      targets.set(`${alias}:${containerPort}`, { instanceId, service, port: containerPort, alias });
    }
  }
  return [...targets.values()];
}

/** Each target with what it answered (`failure` null: reached), or null when the command itself did not work. */
export async function probeTargets(targets: Target[], exec: DockerExec = dockerExec): Promise<(Target & { failure: RouteFailure | null })[] | null> {
  const outcomes: (Target & { failure: RouteFailure | null })[] = [];
  for (let start = 0; start < targets.length; start += BATCH) {
    const batch = targets.slice(start, start + BATCH);
    const result = await exec(["exec", NGINX_CONTAINER, "sh", "-c", BATCH_SCRIPT, "sh", ...batch.flatMap(({ alias, port }, index) => [String(index), alias, String(port)])]);
    if (result.code !== 0) return null;
    const codes = new Map([...result.stdout.matchAll(/^(\d+) (\d+)$/gm)].map((match) => [Number(match[1]), Number(match[2])]));
    for (const [index, target] of batch.entries()) {
      const code = codes.get(index);
      if (code === undefined) return null;
      const { failure } = classifyProbe({ code, stdout: "", stderr: "" });
      if (failure === "probe-failed") return null;
      outcomes.push({ ...target, failure });
    }
  }
  return outcomes;
}

export class ProxyWatcher {
  private running: ReadonlySet<number> = new Set();
  /** Routes that failed the last look but not yet a second one. */
  private suspects = new Set<string>();
  private known = new Map<number, RouteFacts[]>();
  private pending = new Set<number>();
  private timer: NodeJS.Timeout | null = null;
  private dueAt = Infinity;
  private started = false;
  private looking = false;
  private looked = false;
  private again = false;
  private listeners = new Set<() => void>();

  constructor(private readonly exec: DockerExec = dockerExec, private readonly targets: () => Target[] = routedServices) {}

  start(): void {
    this.started = true;
    this.lookIn(5_000);
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dueAt = Infinity;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The projects whose containers all run; the rest are down or not deployed, and need no look at the proxy. */
  watch(instanceIds: ReadonlySet<number>): void {
    const added = [...instanceIds].filter((id) => !this.running.has(id));
    this.running = instanceIds;
    if (added.length === 0) return;
    // At start-up every project is new; later, one that appears was just started.
    if (this.looked) for (const id of added) this.pending.add(id);
    this.lookIn(1_000);
  }

  /** The containers or routes of a project changed: what was known is about the old ones. */
  changed(instanceId: number): void {
    if (!this.started) return;
    this.pending.add(instanceId);
    this.lookIn(500);
  }

  /** Something else changed, such as a route or the proxy's configuration. */
  lookSoon(): void {
    this.lookIn(500);
  }

  routes(instanceId: number): RouteFacts[] | "pending" | null {
    if (this.pending.has(instanceId)) return "pending";
    return this.known.get(instanceId) ?? null;
  }

  private lookIn(ms: number): void {
    if (!this.started) return;
    if (this.looking) { this.again = true; return; }
    const at = Date.now() + ms;
    if (this.timer && this.dueAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.dueAt = at;
    this.timer = setTimeout(() => { this.timer = null; this.dueAt = Infinity; void this.look(); }, ms);
    this.timer.unref();
  }

  async look(): Promise<void> {
    if (this.looking) { this.again = true; return; }
    this.looking = true;
    this.again = false;
    const before = JSON.stringify([[...this.known], [...this.pending]]);
    const waited = new Set(this.pending);
    try {
      const targets = this.targets().filter(({ instanceId }) => this.running.has(instanceId));
      const outcomes = targets.length > 0 ? await probeTargets(targets, this.exec) : [];
      const known = new Map<number, RouteFacts[]>();
      const suspects = new Set<string>();
      if (outcomes) {
        for (const { instanceId, service, port, alias, failure } of outcomes) {
          const key = `${alias}:${port}`;
          // A project that just changed is reported as it is: its state says "starting" for as long as that is what a failure means.
          const confirmed = failure !== null && (this.suspects.has(key) || waited.has(instanceId));
          if (failure !== null) suspects.add(key);
          known.set(instanceId, [...(known.get(instanceId) ?? []), { service, port, failure: confirmed ? FAILURES.get(failure) ?? "no answer" : null }]);
        }
      }
      this.known = known;
      this.suspects = suspects;
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "status.proxy-watch-failed");
      this.known = new Map();
      this.suspects = new Set();
    } finally {
      for (const id of waited) this.pending.delete(id);
      this.looking = false;
      this.looked = true;
    }
    if (JSON.stringify([[...this.known], [...this.pending]]) !== before) {
      for (const listener of this.listeners) {
        try { listener(); } catch (err) { logger.warn({ err }, "status.proxy-listener-failed"); }
      }
    }
    this.lookIn(this.again ? 500 : this.suspects.size > 0 ? RECHECK_MS : INTERVAL_MS);
  }
}

export const proxyWatcher = new ProxyWatcher();
