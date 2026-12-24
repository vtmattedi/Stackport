import { useQuery } from "@tanstack/react-query";
import { Loader, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ContainerInfo, IngressHealth, ProjectDomain } from "../../api/types";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { jsonEqual, useSystemSelector } from "../../context/SystemContext";
import { certificateNote, openPorts, routeFailure } from "../../lib/ingress";
import { cn } from "../../lib/utils";
import { useProjectPage } from "./ProjectContext";
import { useProjectTcpExposures } from "./useProjectData";
import styles from "./TrafficPath.module.scss";

const SHOWN_ROUTES = 4;

type Tone = "ok" | "bad" | "idle";

/** The way from the internet to each container, so a break shows where it is. */
export function TrafficPath() {
  const { instance, domains, docker, path } = useProjectPage();
  const routed = domains.filter((host) => host.service && host.containerPort);
  const health = useQuery({
    queryKey: ["project", instance.id, "ingress-health"], queryFn: () => api.getProjectIngressHealth(instance.id),
    enabled: routed.length > 0 && !instance.paused, retry: false, refetchInterval: 30_000,
  });
  const names = domains.map((host) => host.domain);
  const certificates = useSystemSelector((snap) => (snap.system?.certbot?.entries ?? []).filter((entry) => names.includes(entry.domain)), jsonEqual);
  const containers = docker?.stack?.containers ?? [];

  const targets = [...new Set(routed.map((host) => `${host.service}:${host.containerPort}`))];
  const routedServices = new Set(routed.map((host) => host.service));
  // Ports are a second way in, with or without a hostname.
  const [forwards] = useProjectTcpExposures(instance.id, true);
  const doors = containers.map((item) => {
    const service = item.service ?? item.name;
    return { item, service, ports: [...new Set([...forwards.filter((forward) => forward.service === service).map((forward) => forward.publicPort), ...openPorts(item.ports)])] };
  });
  const open = doors.filter(({ ports }) => ports.length > 0);
  const others = doors.filter(({ service, ports }) => ports.length === 0 && !routedServices.has(service));
  const openList = open.length > 0 && (
    <div className={styles.inside}>
      <small>Open to the internet on a port</small>
      <ul>{open.map(({ item, service, ports }) => <li key={item.id} data-running={item.state === "running" || undefined} className="mono">{service} :{ports.join(", :")}</li>)}</ul>
    </div>
  );

  return (
    <section className={styles.card} aria-labelledby="traffic-heading">
      <header>
        <h2 id="traffic-heading">How traffic gets here</h2>
        {routed.length > 0 && !instance.paused && (
          <span className={styles.checked}>
            {health.dataUpdatedAt > 0 && <>checked <TimeAgo ts={new Date(health.dataUpdatedAt).toISOString()} /></>}
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => void health.refetch()} disabled={health.isFetching} aria-label="Check again" title="Check again">
              {health.isFetching ? <Loader size={14} className="spin" /> : <RefreshCw size={14} />}
            </Button>
          </span>
        )}
      </header>
      {targets.length === 0 ? (
        <div className={styles.none}>
          <p>{domains.length > 0 ? "Its hostname does not lead to a container yet." : open.length > 0 ? "No hostname leads here." : "Nothing on the internet leads here yet."}</p>
          <Button asChild variant="outline"><Link to={path("domains")}>{domains.length > 0 ? "Choose where it leads" : "Add a hostname"}</Link></Button>
          {openList}
        </div>
      ) : (
        <div className={styles.path}>
          <div className={styles.node}>Internet</div>
          <ul className={styles.routes}>
            {targets.slice(0, SHOWN_ROUTES).map((target) => {
              const hosts = routed.filter((host) => `${host.service}:${host.containerPort}` === target);
              const container = containers.find((item) => (item.service ?? item.name) === hosts[0].service);
              const end = serviceState(hosts, container, health.data, instance.paused);
              return (
                <li key={target}>
                  <Wire tone={instance.paused ? "idle" : "ok"} />
                  <div className={cn(styles.node, styles.host)}>
                    <a className="mono" href={`${hosts[0].useSsl ? "https" : "http"}://${hosts[0].domain}`} target="_blank" rel="noreferrer">{hosts[0].domain}</a>
                    <small>{instance.paused ? "Paused, does not answer" : <CertificateNote host={hosts[0]} entry={certificates.find((item) => item.domain === hosts[0].domain)} />}
                      {hosts.length > 1 && <>, <Link to={path("domains")}>{hosts.length - 1} more</Link></>}</small>
                  </div>
                  <Wire tone={end.tone} />
                  <div className={styles.node} data-tone={end.tone}><span className="mono">{hosts[0].service}<span className={styles.port}>:{hosts[0].containerPort}</span></span><small>{end.note}</small></div>
                </li>
              );
            })}
            {targets.length > SHOWN_ROUTES && <li className={styles.more}><Link to={path("domains")}>{targets.length - SHOWN_ROUTES} more routes</Link></li>}
          </ul>
          {openList}
          {others.length > 0 && (
            <div className={styles.inside}>
              <small>Not reachable from the internet</small>
              <ul>{others.map(({ item, service }) => <li key={item.id} data-running={item.state === "running" || undefined} className="mono">{service}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Wire({ tone }: { tone: Tone }) {
  return <span className={styles.wire} data-tone={tone} aria-hidden="true" />;
}

function CertificateNote({ host, entry }: { host: ProjectDomain; entry: Parameters<typeof certificateNote>[1] }) {
  const note = certificateNote(host.useSsl, entry);
  return <span data-tone={note.tone}>{note.text}</span>;
}

function serviceState(hosts: ProjectDomain[], container: ContainerInfo | undefined, health: IngressHealth | undefined, paused: boolean): { tone: Tone; note: string } {
  if (container && container.state !== "running") return { tone: "bad", note: container.status || "Not running" };
  if (paused) return { tone: "idle", note: container ? "Running" : "No container" };
  if (health?.status === "nginx-unavailable") return { tone: "bad", note: "The proxy cannot reach it" };
  const route = health?.routes.find((item) => hosts.some((host) => host.domain === item.domain));
  if (route) return route.reachable ? { tone: "ok", note: "Answers" } : { tone: "bad", note: routeFailure(route.failure) };
  return container ? { tone: "idle", note: container.status || "Running" } : { tone: "idle", note: "No container yet" };
}
