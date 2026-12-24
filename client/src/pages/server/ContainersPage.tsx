import { lazy, Suspense, useState } from "react";
import { ChevronDown, Ellipsis, Hammer, Loader, Play, ScrollText, Search, Square, SquareTerminal } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ComposeStack, ContainerInfo } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { ProjectGlyph } from "../../components/ProjectGlyph";
import { ServiceError } from "../../components/ServiceError";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem } from "../../components/ui/menu";
import { Segmented } from "../../components/ui/segmented";
import { useSystem } from "../../context/SystemContext";
import { containerGroups, matchesContainer, type ContainerGroup, type StackState } from "../../lib/containers";
import { notify } from "../../lib/notify";
import listStyles from "../projects/ProjectList.module.scss";
import styles from "./Server.module.scss";
import { NetworkHeadroomNotice } from "./NetworkHeadroomNotice";

// The terminal dialogs pull in xterm (~90 KB gzipped); load it only when one opens.
const ContainerShellDialog = lazy(() => import("../../components/ContainerShellDialog").then((module) => ({ default: module.ContainerShellDialog })));
const ContainerLogDialog = lazy(() => import("../../components/ContainerLogDialog").then((module) => ({ default: module.ContainerLogDialog })));

type ComposeOp = "up" | "down" | "build";
type Tool = { kind: "logs" | "shell"; container: ContainerInfo };
const DONE: Record<ComposeOp, string> = { up: "started", down: "stopped", build: "built" };
const FAILED: Record<ComposeOp, string> = { up: "did not start", down: "did not stop", build: "could not be built" };
const GLYPH = { running: "ready", partial: "problem", stopped: "down" } as const;

/** Server > Containers: Stackport's projects first, then everything else on the machine. */
export default function ContainersPage() {
  const { system, instances } = useSystem();
  const docker = system?.docker;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | StackState>("all");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [tool, setTool] = useState<Tool | null>(null);

  if (!docker) return <p className={styles.empty}>Loading…</p>;
  if (!docker.available) return <ServiceError service="Docker" reason={docker.reason} />;

  const groups = containerGroups(docker.stacks, docker.standalone, instances ?? []);
  const matching = groups.filter((group) => group.containers.some((container) => matchesContainer(group, container, search)) || (!group.containers.length && !search));
  const shown = matching.filter((group) => filter === "all" || group.state === filter);
  const count = (state: StackState) => matching.filter((group) => group.state === state).length;
  const running = groups.flatMap(({ containers }) => containers).filter(({ state }) => state === "running").length;
  const total = groups.reduce((sum, { containers }) => sum + containers.length, 0);
  const toggle = (key: string) => setOpen((current) => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; });

  const section = (title: string, list: ContainerGroup[]) => list.length > 0 && (
    <section className={styles.list} aria-label={title}>
      <h2>{title}</h2>
      <ul>{list.map((group) => <GroupRow key={group.key} group={group} search={search} open={open.has(group.key) !== !!search.trim()} onToggle={() => toggle(group.key)} onTool={setTool} />)}</ul>
    </section>
  );

  return (
    <>
      <NetworkHeadroomNotice />
      <div className={listStyles.toolbar} style={{ marginBottom: 0 }}>
        <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setOpen(new Set()); }} aria-label="Search containers" placeholder="Search project, container or image" /></div>
        <Segmented label="Show" value={filter} onChange={setFilter} options={[
          { value: "all", label: "All", count: matching.length }, { value: "running", label: "Running", count: count("running") },
          { value: "partial", label: "Partly", count: count("partial") }, { value: "stopped", label: "Stopped", count: count("stopped") },
        ]} />
        <span className={styles.total}>{running} of {total} containers run{docker.version && `, Docker ${docker.version}`}</span>
      </div>
      {shown.length === 0 && <p className={styles.empty}>{groups.length ? "Nothing matches." : "No containers on this server yet."}</p>}
      {section("Projects", shown.filter(({ kind }) => kind === "project"))}
      {section("Other stacks", shown.filter(({ kind }) => kind === "stack"))}
      {section("Single containers", shown.filter(({ kind }) => kind === "single"))}
      {tool && <Suspense fallback={null}>{tool.kind === "shell"
        ? <ContainerShellDialog container={tool.container} onClose={() => setTool(null)} />
        : <ContainerLogDialog container={tool.container} onClose={() => setTool(null)} />}</Suspense>}
    </>
  );
}

function GroupRow({ group, search, open, onToggle, onTool }: { group: ContainerGroup; search: string; open: boolean; onToggle: () => void; onTool: (tool: Tool) => void }) {
  const { containers, state } = group;
  const up = containers.filter((container) => container.state === "running").length;
  const matched = search.trim() ? containers.filter((container) => matchesContainer(group, container, search)) : containers;
  return (
    <li>
      <div className={styles.row}>
        <ProjectGlyph size={26} status={GLYPH[state]} plates={containers.length} />
        <button type="button" className={styles.open} aria-expanded={open} onClick={onToggle}>
          <strong>{group.name}</strong>
          <span data-state={state}>{containers.length === 1 ? containers[0]!.status || containers[0]!.state : state === "running" ? `${up} running` : `${up} of ${containers.length} running`}</span>
        </button>
        <span className={styles.usage}>{group.cpu !== null && <><b>{group.cpu.toFixed(1)}%</b> CPU</>}</span>
        <span className={styles.usage}>{group.memory && <><b>{group.memory}</b> memory</>}</span>
        <span className={styles.tools}>
          {group.instanceId !== null ? <Button asChild variant="ghost" size="sm"><Link to={`/instances/${group.instanceId}`}>Open project</Link></Button> : group.stack && <StackMenu stack={group.stack} state={state} />}
        </span>
        <ChevronDown size={16} className={styles.chevron} data-open={open || undefined} aria-hidden="true" />
      </div>
      {open && <ul className={styles.containers}>{matched.map((container) => (
        <li key={container.id}>
          <span className={styles.containerName}><span className="mono">{container.service ?? container.name}</span><small className="mono">{container.image}</small></span>
          <span className={styles.containerState} data-running={container.state === "running" || undefined}>{container.status || container.state}{container.healthCheckIgnored && <small>Not part of the project's health</small>}</span>
          <span>{container.stats ? `${container.stats.cpu} CPU, ${container.stats.mem.split(" / ")[0]}` : ""}{container.ports && <small className="mono">{container.ports}</small>}</span>
          <span className={styles.tools}>
            <Button type="button" variant="outline" size="sm" onClick={() => onTool({ kind: "logs", container })} aria-label={`Logs of ${container.name}`}><ScrollText size={14} />Logs</Button>
            <Button type="button" variant="outline" size="sm" disabled={container.state !== "running"} title={container.state === "running" ? undefined : "The container has to run first"} onClick={() => onTool({ kind: "shell", container })} aria-label={`Terminal in ${container.name}`}><SquareTerminal size={14} />Terminal</Button>
          </span>
        </li>
      ))}</ul>}
    </li>
  );
}

/** A stack Stackport did not create can only be started, stopped and built. */
function StackMenu({ stack, state }: { stack: ComposeStack; state: StackState }) {
  const { refreshSystem } = useSystem();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  async function run(op: ComposeOp) {
    if (op === "down" && !(await confirm({ title: `Stop ${stack.name}?`, description: "Its containers stop until someone starts them again.", confirmLabel: "Stop", destructive: true }))) return;
    setBusy(true);
    const id = notify.loading(`${stack.name}: working on it`);
    try {
      const result = await api.composeAction(stack.name, op);
      if (!result.ok) throw new Error(result.output || "Docker gave no reason.");
      notify.success(`${stack.name} ${DONE[op]}.`, { id });
      if (op !== "build") refreshSystem();
    } catch (error) {
      notify.error(error, `${stack.name} ${FAILED[op]}`, { id });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Menu label={`Actions for ${stack.name}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Actions for ${stack.name}`}>{busy ? <Loader size={16} className="spin" /> : <Ellipsis size={16} />}</Button>}>
      {state !== "running" && <MenuItem onSelect={() => void run("up")}><Play />Start</MenuItem>}
      {state !== "stopped" && <MenuItem danger onSelect={() => void run("down")}><Square />Stop</MenuItem>}
      <MenuItem onSelect={() => void run("build")}><Hammer />Build its images</MenuItem>
    </Menu>
  );
}
