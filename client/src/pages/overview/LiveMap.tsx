import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { ProjectView } from "../../api/types";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { useMediaQuery, usePhone } from "../../hooks/useMediaQuery";
import type { HomeProject } from "../../lib/homeStatus";
import { organizationHref } from "../../lib/organizationUrl";
import type { ProjectSummary } from "../../lib/overview";
import { EMPTY_ORGANIZATION_FILTERS, facetValue, MISSING_FACET } from "../../lib/projectOrganization";
import { cn } from "../../lib/utils";
import styles from "./LiveMap.module.scss";

interface Props {
  projects: ProjectView[];
  summaries: ReadonlyMap<number, ProjectSummary>;
  observed: ReadonlyMap<number, HomeProject>;
  /** The proxy's request log cannot be read, so there is no traffic to show. */
  unmeasured: boolean;
}

interface MapGroup { key: string; label: string; projects: ProjectView[]; live: number; rate: number }

const rateText = (rate: number): string => rate >= 10 ? String(Math.round(rate)) : rate >= 1 ? rate.toFixed(1) : rate > 0 ? "<1" : "0";

function groupProjects({ projects, summaries, observed }: Omit<Props, "unmeasured">): MapGroup[] {
  const groups = new Map<string, MapGroup>();
  for (const project of projects) {
    const key = project.groupName ?? "";
    const group = groups.get(key) ?? { key, label: project.groupName ?? "Ungrouped", projects: [], live: 0, rate: 0 };
    group.projects.push(project);
    if (summaries.get(project.id)?.status === "ready") group.live++;
    for (const { id } of project.instances) {
      const traffic = observed.get(id)?.traffic;
      if (traffic && traffic.windowS > 0) group.rate += traffic.requests / traffic.windowS;
    }
    groups.set(key, group);
  }
  const list = [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || a.label.localeCompare(b.label));
  if (list.length === 1 && !list[0]!.key) list[0]!.label = "Projects";
  return list;
}

/** The whole server at a glance: requests come in on the left and reach the groups of projects on the right. */
export function LiveMap(props: Props) {
  const { projects, summaries, observed, unmeasured } = props;
  const phone = usePhone();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const groups = useMemo(() => groupProjects({ projects, summaries, observed }), [projects, summaries, observed]);
  const measured = !unmeasured && [...observed.values()].some(({ traffic }) => traffic !== null);
  const rate = groups.reduce((sum, group) => sum + group.rate, 0);
  const map = useRef<HTMLElement>(null);
  const wires = useWires(map, groups.length, !phone);
  const allDown = projects.length > 0 && projects.every(({ id }) => summaries.get(id)?.status === "down");

  return (
    <section ref={map} className={styles.map} aria-label="Live map of the projects">
      {!phone && <svg className={styles.wires} aria-hidden="true">
        {groups.map((group, index) => wires[index] && <g key={group.key}>
          <path d={wires[index]} data-busy={rate > 0 || undefined} />
          {rate > 0 && !still && wires[index].includes("C") && <circle r={3}><animateMotion dur={`${Math.max(1.1, 3.4 + (index % 4) * 0.35 - Math.log10(1 + rate * 10)).toFixed(1)}s`} repeatCount="indefinite" path={wires[index]} /></circle>}
        </g>)}
      </svg>}
      <Link to="/traffic/overview" className={styles.gate} data-gate>
        <ProjectGlyph status={allDown ? "down" : "ready"} plates={3} size={phone ? 44 : 64} />
        <span>
          <strong>{measured ? `${rateText(rate)} req/s` : unmeasured ? "Not measured" : "No requests"}</strong>
          <small>{measured ? "through the proxy now" : unmeasured ? "the request log cannot be read" : "in the last few minutes"}</small>
        </span>
      </Link>
      <div className={cn(styles.groups, groups.length === 1 && styles.single)}>
        {groups.map((group) => (
          <section key={group.key} className={styles.group} data-group aria-label={group.label}>
            <h3><Link to={organizationHref("/projects", "group", { ...EMPTY_ORGANIZATION_FILTERS, group: group.key ? facetValue(group.key) : MISSING_FACET })}>{group.label}</Link><span>{group.live}/{group.projects.length} live</span></h3>
            <ul>
              {group.projects.map((project) => {
                const summary = summaries.get(project.id);
                const status = summary?.status ?? "unknown";
                return <li key={project.id}>
                  <Link to={`/projects/${project.id}`} title={`${project.name}: ${summary?.label ?? "Unconfirmed"}${summary?.reason ? `. ${summary.reason}` : ""}`} data-status={summary?.needs && status === "ready" ? "problem" : status}>
                    <ProjectGlyph status={summary?.needs && status === "ready" ? "problem" : status} plates={summary?.plates} size={34} />
                    <span>{project.name}</span>
                    <span className="sr-only">, {summary?.label ?? "Unconfirmed"}</span>
                  </Link>
                </li>;
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

/** A curve from the gate to the first group of each row, and a short link from each group to the next. Redrawn when the layout changes. */
function useWires(map: React.RefObject<HTMLElement | null>, count: number, enabled: boolean): string[] {
  const [paths, setPaths] = useState<string[]>([]);
  useLayoutEffect(() => {
    const root = map.current;
    if (!root || !enabled) { setPaths([]); return; }
    const draw = () => {
      const box = root.getBoundingClientRect();
      const gate = root.querySelector("[data-gate] svg")?.getBoundingClientRect();
      if (!gate) return;
      const x0 = gate.right - box.left + 14;
      const y0 = gate.top - box.top + gate.height / 2;
      let before: DOMRect | null = null;
      setPaths([...root.querySelectorAll("[data-group]")].map((element) => {
        const target = element.getBoundingClientRect();
        const x = target.left - box.left;
        const y = target.top - box.top + target.height / 2;
        const neighbour = before && Math.abs(before.top - target.top) < 4 ? before : null;
        before = target;
        if (neighbour) return `M${(neighbour.right - box.left).toFixed(0)} ${y.toFixed(0)}H${x.toFixed(0)}`;
        return `M${x0.toFixed(0)} ${y0.toFixed(0)}C${(x0 + 60).toFixed(0)} ${y0.toFixed(0)} ${(x - 60).toFixed(0)} ${y.toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)}`;
      }));
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    for (const element of root.querySelectorAll("[data-group]")) observer.observe(element);
    return () => observer.disconnect();
  }, [map, count, enabled]);
  return paths;
}
