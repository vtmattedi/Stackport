import type { AppUpdateSummary, BackupSchedule, CertbotEntry, ComposeStack, Instance } from "../api/types";
import { daysLeft } from "./ingress";
import { projectNeedsAttention, sentence, type HomeIssue, type HomeProject } from "./homeStatus";
import { findProjectStack, isUnchecked, projectStatus, projectStatusLabel, type ProjectStatusKind } from "./projectStatus";

/** What the overview says about the projects, worked out here so it can be tested without a browser. */

export interface ProjectSummary {
  status: ProjectStatusKind;
  /** Some instance needs a look, even if the main one is live. */
  needs: boolean;
  /** The state in words: "Live, deploy failed". */
  label: string;
  /** The second half of the label. */
  note: string | null;
  /** Why the main instance is not live, as a sentence. */
  reason: string | null;
  /** Live, but it has no health check. */
  unchecked: boolean;
  /** Containers of the main instance, for its glyph. */
  plates: number;
}

const ISSUE_NOTE: Record<string, string> = {
  project_deploy_failed: "deploy failed", project_error_rate: "returning errors", project_latency: "slow",
};

type OwnInstance = Pick<Instance, "id" | "isPrimary" | "instanceName">;

export function summarizeProject(instances: OwnInstance[], observed: ReadonlyMap<number, HomeProject>): ProjectSummary {
  const status = projectStatus(instances, (id) => observed.get(id)?.displayState);
  const primary = instances.find((instance) => instance.isPrimary) ?? instances[0];
  const main = primary && observed.get(primary.id);
  const label = projectStatusLabel(status);
  const other = instances.find((instance) => instance !== primary && ["down", "problem"].includes(observed.get(instance.id)?.displayState ?? ""));
  const note = main?.alerts.map(({ code }) => ISSUE_NOTE[code]).find(Boolean)
    ?? (other ? `${other.instanceName} is ${observed.get(other.id)?.displayState === "down" ? "down" : "unstable"}` : null);
  const unchecked = isUnchecked(main);
  return {
    status, note, unchecked,
    reason: status !== "ready" && main?.reason && main.displayState !== "unknown" ? sentence(main.reason) : null,
    needs: instances.some((instance) => { const state = observed.get(instance.id); return state !== undefined && projectNeedsAttention(state); }),
    label: note ? `${label}, ${note}` : unchecked ? `${label}, not checked` : label,
    plates: main?.containers.total || 1,
  };
}

const list = (parts: string[]): string => parts.length < 3 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The page's title: how many projects are up, then what the others are. `past` when the state is only the last known one. */
export function headline(projects: Pick<ProjectSummary, "status" | "needs">[], past = false): { title: string; detail: string } {
  const total = projects.length;
  if (total === 0) return { title: "No projects yet", detail: "" };
  const of = (status: ProjectStatusKind) => projects.filter((project) => project.status === status).length;
  const live = of("ready");
  if (of("unknown") === total) return { title: "The state of your projects is not confirmed", detail: "" };
  const parts = [
    of("down") && count(of("down"), "is down", "are down"),
    of("problem") && count(of("problem"), "is unstable", "are unstable"),
    of("starting") && count(of("starting"), "is starting", "are starting"),
    of("paused") && count(of("paused"), "is paused", "are paused"),
    of("not-deployed") && count(of("not-deployed"), "is not deployed", "are not deployed"),
    of("unknown") && count(of("unknown"), "is not confirmed", "are not confirmed"),
    projects.some(({ status, needs }) => status === "ready" && needs)
      && count(projects.filter(({ status, needs }) => status === "ready" && needs).length, "live project needs a look", "live projects need a look"),
  ].filter((part): part is string => !!part);
  const title = live === total ? total === 1 ? `Your project ${past ? "was" : "is"} live` : `${total === 2 ? "Both" : `All ${total}`} projects ${past ? "were" : "are"} live`
    : `${live} of ${total} projects ${live === 1 ? (past ? "was" : "is") : past ? "were" : "are"} live`;
  return { title, detail: list(parts) };
}

export type NeedAction = { label: string; run: "deploy" | "restart" } | { label: string; to: string };
export interface Need {
  id: string;
  critical: boolean;
  title: string;
  details: string[];
  since: string | null;
  instanceId: number | null;
  /** The first one is the suggested fix. */
  actions: NeedAction[];
}

interface Wording { title: string; detail: string; actions: NeedAction[] }

function hostWording(alert: HomeIssue): Wording {
  switch (alert.code) {
    case "host_docker_down": return { title: "Docker does not answer", detail: "The state of your projects cannot be read. They may still be running.", actions: [{ label: "Open server health", to: "/server/health" }] };
    case "host_nginx_down": return { title: "The proxy is not running", detail: "No hostname is being served, so every site is unreachable.", actions: [{ label: "Open the proxy", to: "/domains/proxy" }] };
    case "host_disk_low": return { title: "The disk is nearly full", detail: alert.message, actions: [{ label: "Free up space", to: "/server/storage" }] };
    default: return { title: alert.subject, detail: alert.message, actions: [{ label: "Open server health", to: "/server/health" }] };
  }
}

function projectWording(alert: HomeIssue, id: number, state: HomeProject | undefined, stack: ComposeStack | null): Wording {
  const page = `/instances/${id}`;
  const logs = { label: "Open logs", to: `${page}/logs` };
  const restart = { label: "Restart", run: "restart" as const };
  const stopped = stack?.containers.find((container) => container.state !== "running" && !container.healthCheckIgnored);
  switch (alert.code) {
    case "project_down": return {
      title: `${alert.subject} is down`,
      detail: stopped ? `${stopped.service ?? stopped.name}: ${stopped.status}` : state ? `${state.containers.running} of ${state.containers.total} containers are running.` : alert.message,
      // With no containers at all there is nothing to restart.
      actions: stack ? [restart, logs] : [{ label: "Deploy", run: "deploy" }, logs],
    };
    case "project_unhealthy": case "home_project_state": return {
      title: `${alert.subject} is ${alert.severity === "critical" ? "down" : "unstable"}`,
      detail: state?.reason && state.displayState !== "unknown" ? sentence(state.reason) : alert.message, actions: [logs, restart],
    };
    case "project_deploy_failed": return {
      title: `${alert.subject} failed to deploy`,
      detail: state?.displayState === "ready" ? "The previous version is still live." : "The new version did not start.",
      actions: [{ label: "See what went wrong", to: `${page}/deployments` }, { label: "Try again", run: "deploy" }],
    };
    case "project_error_rate": return { title: `${alert.subject} is returning errors`, detail: alert.message, actions: [logs, { label: "See requests", to: "/traffic/requests" }] };
    case "project_latency": return { title: `${alert.subject} is slow`, detail: alert.message, actions: [{ label: "See traffic", to: "/traffic/overview" }, logs] };
    default: return { title: `${alert.subject} has a problem`, detail: alert.message, actions: [{ label: "Open project", to: page }, logs] };
  }
}

/** The list of what is wrong, one entry per project, worst first (the alerts come sorted). */
export function needs(alerts: HomeIssue[], observed: ReadonlyMap<number, HomeProject>, instances: ReadonlyMap<number, Pick<Instance, "composeName">>, stacks: ComposeStack[]): Need[] {
  const out: Need[] = [];
  const byInstance = new Map<number, Need>();
  for (const alert of alerts) {
    const id = alert.projectId;
    const instance = id === null ? undefined : instances.get(id);
    const { title, detail, actions } = id === null ? hostWording(alert) : projectWording(alert, id, observed.get(id), instance ? findProjectStack(instance, stacks) : null);
    const known = id === null ? undefined : byInstance.get(id);
    if (known) {
      known.details.push(`${title.slice(alert.subject.length + 1, alert.subject.length + 2).toUpperCase()}${title.slice(alert.subject.length + 2)}.`);
      if (known.actions.length < 2) known.actions.push(...actions.slice(0, 1));
      continue;
    }
    const need: Need = { id: alert.id, critical: alert.severity === "critical", title, details: [detail], since: alert.since, instanceId: id, actions: actions.slice(0, 2) };
    out.push(need);
    if (id !== null) byInstance.set(id, need);
  }
  return out;
}

export interface Upcoming { id: string; subject: string; text: string; at: string | null; to: string; tone: "ok" | "warn" | "bad" }

const SOON_DAYS = 30;

/** What the server will do, or needs doing, before long: certificates, backups, updates and tokens that run out. */
export function upcoming({ certificates = [], schedules = [], update, tokens = [], reclaimable, now = Date.now() }: {
  certificates?: Pick<CertbotEntry, "domain" | "expiresAt" | "status">[];
  schedules?: Pick<BackupSchedule, "scope" | "enabled" | "nextRun">[];
  update?: AppUpdateSummary | null;
  tokens?: { id: number; name: string; expiresAt: string | null; revokedAt: string | null }[];
  /** Docker's own words for what the build cache takes up, like "6.4GB (52%)". */
  reclaimable?: string | null;
  now?: number;
}): Upcoming[] {
  const out: Upcoming[] = [];
  if (update?.installedWithdrawn || update?.latest) {
    out.push({
      id: "update", subject: `Stackport ${update.latest?.label ?? ""}`.trim(), to: "/server/updates", at: null, tone: update.installedWithdrawn ? "bad" : "ok",
      text: update.installedWithdrawn ? "should replace the installed version, which was withdrawn" : "is ready to install",
    });
  }
  const dated = certificates.filter((entry): entry is typeof entry & { expiresAt: string } => !!entry.expiresAt)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  const expiring = dated.filter(({ expiresAt }) => daysLeft(expiresAt, now) < SOON_DAYS);
  // With nothing close, the first one to run out still says how long there is.
  for (const { domain, expiresAt } of (expiring.length ? expiring : dated).slice(0, expiring.length ? 3 : 1)) {
    const days = daysLeft(expiresAt, now);
    out.push({
      id: `certificate:${domain}`, subject: domain, to: `/domains/hostnames?q=${encodeURIComponent(domain)}`, at: expiresAt,
      text: days < 0 ? "certificate has expired" : "certificate expires, renewal is automatic", tone: days < 0 ? "bad" : days < 14 ? "warn" : "ok",
    });
  }
  if (expiring.length > 3) out.push({ id: "certificates", subject: `${expiring.length - 3} more certificates`, text: `expire within ${SOON_DAYS} days, renewal is automatic`, to: "/domains/hostnames", at: null, tone: "ok" });
  for (const { scope, enabled, nextRun } of schedules) {
    if (enabled && nextRun) out.push({ id: `backup:${scope}`, subject: scope === "full" ? "Full backup" : "Settings backup", text: "runs", to: "/server/backups", at: new Date(nextRun).toISOString(), tone: "ok" });
  }
  for (const { id, name, expiresAt, revokedAt } of tokens) {
    if (revokedAt || !expiresAt) continue;
    const days = daysLeft(expiresAt, now);
    if (days >= 0 && days < SOON_DAYS) out.push({ id: `token:${id}`, subject: name, text: "API token expires", to: "/settings/api", at: expiresAt, tone: days < 7 ? "warn" : "ok" });
  }
  const size = /^([\d.]+)\s*(GB|TB)/i.exec(reclaimable ?? "");
  if (size && (size[2]!.toUpperCase() === "TB" || Number(size[1]) >= 1)) {
    out.push({ id: "docker", subject: "Docker", text: `can free ${size[1]} ${size[2]!.toUpperCase()} of build cache`, to: "/server/storage", at: null, tone: "ok" });
  }
  return out.sort((a, b) => Number(b.tone === "bad") - Number(a.tone === "bad") || (a.at ?? "9").localeCompare(b.at ?? "9"));
}

/** "in 11 days", "tonight" is not attempted: the reader's evening is not the server's. */
export function timeUntil(at: string | null, now = Date.now()): string {
  if (!at) return "any time";
  const minutes = Math.round((Date.parse(at) - now) / 60_000);
  if (minutes < 0) return "now";
  if (minutes < 60) return `in ${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

/** At most `size` averages of a longer series; gaps stay gaps. */
export function condense(values: readonly (number | null)[], size = 48): (number | null)[] {
  if (values.length <= size) return [...values];
  return Array.from({ length: size }, (_, index) => {
    const part = values.slice(Math.floor(index * values.length / size), Math.floor((index + 1) * values.length / size)).filter((value): value is number => value !== null);
    return part.length ? part.reduce((sum, value) => sum + value, 0) / part.length : null;
  });
}
