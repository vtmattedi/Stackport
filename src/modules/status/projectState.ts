import { clean, type ProjectState, type ProjectStatus } from "./types";

/**
 * One project's state, and why, from Docker, the proxy and the health check. The dashboard and the status stream show the same answer.
 *
 *  paused        the project is stopped on purpose: health checks and auto-deploy are off
 *  not-deployed  no stack, or no container that counts
 *  starting      its containers just changed, and the first check has not finished
 *  down          a container that counts is stopped, the proxy reaches none of its services, or the health check failed twice in a row
 *  problem       "Unstable": a container keeps restarting, Docker calls it unhealthy, the proxy misses one service, or one check failed
 *  ready         "Live": none of the above
 *
 * A container labelled `com.stackport.health.ignore=true` (a one-shot or helper) does not count.
 */

export interface ContainerFacts {
  state: string;
  healthCheckIgnored: boolean;
  /** The Compose service, or the container's name without one. */
  service: string;
  /** What Docker's own HEALTHCHECK says; null when the image has none. */
  health: "healthy" | "unhealthy" | "starting" | null;
  /** Set when it restarted often enough lately to call it a loop. */
  restarts: { count: number; minutes: number } | null;
}

export interface ProjectFacts {
  paused: boolean;
  lastStatus: "up" | "down" | "unknown";
  /** Failed health checks in a row. */
  healthFailures: number;
  /** A health check is set up and runs on a timer. */
  checked: boolean;
}

/** Whether the proxy reaches one routed service. */
export interface RouteFacts { service: string; port: number; failure: string | null }

export interface Surroundings {
  dockerAvailable: boolean;
  /** The kind of the action that is changing the containers now. */
  action: string | null;
  /** The containers changed moments ago, so a failure may only mean "not up yet". */
  settling: boolean;
  /** The proxy's routes to this project: null when nothing is known, `pending` when they are being checked after a change. */
  routes: RouteFacts[] | "pending" | null;
}

export interface DerivedState {
  state: ProjectState;
  reason: string | null;
  /** It rests on one failed check: shown, but no alert until a second one agrees. */
  unconfirmed?: true;
}

const HEALTH_FAILURES_DOWN = 2;

const counted = (containers: ContainerFacts[] | null): ContainerFacts[] => (containers ?? []).filter((container) => !container.healthCheckIgnored);
const isUp = (container: ContainerFacts): boolean => container.state === "running" || container.state === "restarting";

/** "web", "web and db", "web, db and 2 more": names from a Compose file, cut like every other string a person typed. */
function names(services: string[]): string {
  const unique = [...new Set(services)].map((service) => clean(service, 40));
  if (unique.length > 3) return `${unique.slice(0, 2).join(", ")} and ${unique.length - 2} more`;
  return unique.length > 1 ? `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)}` : unique[0] ?? "";
}

function whileActing(kind: string): string {
  if (kind === "restart") return "its containers are restarting";
  if (kind.startsWith("backup")) return "a backup has stopped its containers for a moment";
  if (kind === "rollback") return "a rollback is starting its containers";
  if (kind === "network") return "its containers are moving to another network";
  return "a deploy is starting its containers";
}

const times = (count: number): string => (count === 2 ? "twice" : `${count} times`);

export function deriveProjectState(project: ProjectFacts, containers: ContainerFacts[] | null, around: Surroundings): DerivedState {
  if (project.paused) return { state: "paused", reason: null };
  const failedInARow = project.checked && project.healthFailures >= HEALTH_FAILURES_DOWN;
  const failedOnce = project.checked && !failedInARow && project.lastStatus === "down";

  if (!around.dockerAvailable) {
    // Only the last health check is left to go by.
    if (failedInARow) return { state: "down", reason: `the health check failed ${times(project.healthFailures)} in a row` };
    if (failedOnce) return { state: "problem", reason: "the last health check failed", unconfirmed: true };
    return { state: project.checked && project.lastStatus === "up" ? "ready" : "not-deployed", reason: null };
  }

  const monitored = counted(containers);
  if (monitored.length === 0) return { state: "not-deployed", reason: null };

  const stopped = monitored.filter((container) => !isUp(container));
  if (stopped.length > 0) {
    if (around.action) return { state: "starting", reason: whileActing(around.action) };
    const all = stopped.length === monitored.length;
    return { state: "down", reason: all ? (monitored.length === 1 ? `${names([stopped[0]!.service])} is stopped` : "all its containers are stopped") : `${names(stopped.map(({ service }) => service))} ${stopped.length === 1 ? "is" : "are"} stopped` };
  }

  const loops = monitored.filter((container) => container.restarts !== null || container.state === "restarting");
  const loopReason = (): string => {
    const worst = [...loops].sort((a, b) => (b.restarts?.count ?? 0) - (a.restarts?.count ?? 0))[0]!;
    const service = names([worst.service]);
    if (!worst.restarts) return `${service} is restarting`;
    return `${service} restarted ${times(worst.restarts.count)} in ${worst.restarts.minutes === 1 ? "a minute" : `${worst.restarts.minutes} minutes`}`;
  };

  const busy = around.settling || around.action !== null;
  const routes = Array.isArray(around.routes) ? around.routes : [];
  const missed = routes.filter((route) => route.failure !== null);
  if (routes.length > 0 && missed.length === routes.length) {
    if (busy && loops.length === 0) return { state: "starting", reason: `waiting for ${names(missed.map(({ service }) => service))} to accept connections` };
    // A crash loop is why nothing answers, and says more than the closed port does.
    return { state: "down", reason: loops.length > 0 ? loopReason() : `the proxy can't reach ${names(missed.map(({ service }) => service))} (${missed[0]!.failure}${missed.length === 1 ? `, port ${missed[0]!.port}` : ""})` };
  }
  if (failedInARow) {
    if (busy && loops.length === 0) return { state: "starting", reason: "waiting for the health check to pass" };
    return { state: "down", reason: loops.length > 0 ? loopReason() : `the health check failed ${times(project.healthFailures)} in a row` };
  }

  if (loops.length > 0) {
    if (around.action && loops.every((container) => container.restarts === null)) return { state: "starting", reason: whileActing(around.action) };
    return { state: "problem", reason: loopReason() };
  }
  const unhealthy = monitored.filter((container) => container.health === "unhealthy");
  if (unhealthy.length > 0) return { state: "problem", reason: `Docker reports ${names(unhealthy.map(({ service }) => service))} as unhealthy` };
  if (missed.length > 0 && !busy) return { state: "problem", reason: `the proxy can't reach ${names(missed.map(({ service }) => service))} (${missed[0]!.failure})` };
  if (failedOnce && !busy) return { state: "problem", reason: "the last health check failed; checking again", unconfirmed: true };

  const warming = monitored.filter((container) => container.health === "starting");
  if (warming.length > 0) return { state: "starting", reason: `waiting for Docker's health check of ${names(warming.map(({ service }) => service))}` };
  if (missed.length > 0) return { state: "starting", reason: `waiting for ${names(missed.map(({ service }) => service))} to accept connections` };
  if (project.checked && project.lastStatus !== "up") return { state: "starting", reason: "waiting for the first health check" };
  if (around.routes === "pending") return { state: "starting", reason: "checking that the proxy reaches it" };
  return { state: "ready", reason: null };
}

/** `ok` without a check of its own only when Docker's HEALTHCHECK passes for every container: a healthy database says nothing about the app. */
export function healthOf(project: ProjectFacts, containers: ContainerFacts[] | null = null): ProjectStatus["health"] {
  if (project.checked) return project.lastStatus === "up" ? "ok" : project.lastStatus === "down" ? "failing" : "unknown";
  const monitored = counted(containers);
  return monitored.length > 0 && monitored.every((container) => container.health === "healthy") ? "ok" : "none";
}

/** How many of a project's counted containers run. */
export function containerCounts(containers: Pick<ContainerFacts, "state" | "healthCheckIgnored">[] | null): { running: number; total: number } {
  const monitored = (containers ?? []).filter((container) => !container.healthCheckIgnored);
  return { running: monitored.filter((container) => container.state === "running").length, total: monitored.length };
}
